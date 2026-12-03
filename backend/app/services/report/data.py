"""Данные PDF-отчёта для врача (ТЗ 8.11): один проход по БД, дальше вёрстка — чистая функция.

Период — последние `days` местных дней подопечного, включая сегодня. Опросники IQCODE и повседневных дел
берутся за всё время: врачу важна динамика с первого заполнения.
"""

from __future__ import annotations

import statistics
import uuid
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.i18n.findings import Lang
from app.models import (
    Alert,
    CareRecipient,
    ClockTest,
    ElderSession,
    GameResult,
    IdCard,
    IdCardScan,
    IndexSnapshot,
    JournalEntry,
    Questionnaire,
    Reminder,
    ReminderEvent,
    SpeechTest,
)
from app.schemas.signals import SignalsOut
from app.services.clock.scorer import education_limits_level
from app.services.reminders import ADHERENCE_STATUSES, adherence
from app.services.report import config
from app.services.signal_view import signals_view

DAILY_GAMES = ("sequence", "pairs", "trail")
CHECK_GAMES = ("orientation", "recall")


@dataclass(frozen=True)
class Person:
    full_name: str
    display_name: str
    birth_year: int | None
    education_years: int | None
    reads_writes: bool | None
    wears_glasses: bool
    hearing_aid: bool
    support_level: str
    timezone: str


@dataclass(frozen=True)
class QuestionnaireRow:
    kind: str
    created_at: datetime
    score: float | None
    valid: bool
    flags: tuple[str, ...]
    answers: dict


@dataclass(frozen=True)
class JournalRow:
    kind: str
    occurred_at: datetime
    note: str | None


@dataclass(frozen=True)
class EventRow:
    kind: str  # вид тревоги или `card_view` — открытие страницы нашедшего
    at: datetime


@dataclass(frozen=True)
class MedicationRow:
    kind: str
    title: str
    dose_note: str | None
    drugs: tuple[tuple[str, str | None], ...]
    times: tuple[str, ...]
    days_of_week: tuple[int, ...]
    requires_confirmation: bool


@dataclass(frozen=True)
class WeekAdherence:
    week_start: date
    confirmed: int
    missed: int


@dataclass(frozen=True)
class IndexPoint:
    day: date
    value: float | None
    domains: dict


@dataclass(frozen=True)
class ModeChange:
    day: date
    level: str


@dataclass(frozen=True)
class ExcludedSession:
    day: date
    reason: str | None


@dataclass(frozen=True)
class ClockRow:
    created_at: datetime
    total: int
    contour: int
    numbers: int
    hands: int
    level: str | None  # None — уровень не показывается (образование < 5 лет, 8.1.8)
    findings: tuple[dict, ...]
    raw: dict
    detected: dict


@dataclass(frozen=True)
class CheckRow:
    day: date
    kind: str  # orientation | recall | animals
    value: int | None
    max: int | None
    wrong: tuple[str, ...] = ()


@dataclass(frozen=True)
class SpeechRow:
    created_at: datetime
    status: str
    metrics: dict
    transcript: str | None


@dataclass(frozen=True)
class GameWeek:
    week_start: date
    medians: dict[str, float]


@dataclass
class ReportData:
    person: Person
    lang: Lang
    start: date
    end: date
    generated_at: datetime
    signals: SignalsOut
    education_limited: bool
    iqcode: list[QuestionnaireRow] = field(default_factory=list)
    iadl: list[QuestionnaireRow] = field(default_factory=list)
    gds: list[QuestionnaireRow] = field(default_factory=list)
    journal: list[JournalRow] = field(default_factory=list)
    acute_days: list[date] = field(default_factory=list)
    events: list[EventRow] = field(default_factory=list)
    medications: list[MedicationRow] = field(default_factory=list)
    reminders: list[MedicationRow] = field(default_factory=list)
    adherence_week: int | None = None
    adherence_month: int | None = None
    adherence_weeks: list[WeekAdherence] = field(default_factory=list)
    index: list[IndexPoint] = field(default_factory=list)
    mode_changes: list[ModeChange] = field(default_factory=list)
    excluded: list[ExcludedSession] = field(default_factory=list)
    clock: list[ClockRow] = field(default_factory=list)
    checks: list[CheckRow] = field(default_factory=list)
    speech: list[SpeechRow] = field(default_factory=list)
    game_weeks: list[GameWeek] = field(default_factory=list)


def week_of(day: date) -> date:
    return day - timedelta(days=day.weekday())


def game_value(game: str, metrics: dict) -> float | None:
    """Основная метрика игры, как на графиках кабинета: длина цепочки, точность в %, время в секундах."""

    def number(key: str) -> float | None:
        value = metrics.get(key)
        return float(value) if isinstance(value, int | float) and not isinstance(value, bool) else None

    if game == "sequence":
        return number("span")
    if game == "pairs":
        efficiency = number("efficiency")
        return None if efficiency is None else round(efficiency * 100, 1)
    duration = number("duration_ms")
    return None if duration is None else round(duration / 1000, 1)


def weekly_medians(rows: list[tuple[str, date, dict]]) -> list[GameWeek]:
    buckets: dict[date, dict[str, list[float]]] = defaultdict(lambda: defaultdict(list))
    for game, day, metrics in rows:
        value = game_value(game, metrics)
        if value is not None:
            buckets[week_of(day)][game].append(value)
    return [
        GameWeek(week, {game: round(statistics.median(values), 1) for game, values in games.items()})
        for week, games in sorted(buckets.items())
    ]


def mode_changes(
    sessions: list[tuple[date, str]], before: str | None, changed_at: date | None, current: str, start: date
) -> list[ModeChange]:
    """Смены режима поддержки за период: по сессиям и по последней смене в профиле (ТЗ 8.6.3)."""
    changes: dict[date, str] = {}
    previous = before
    for day, level in sessions:
        if previous is not None and level != previous:
            changes[day] = level
        previous = level
    if changed_at is not None and changed_at >= start:
        changes[changed_at] = current
    return [ModeChange(day, level) for day, level in sorted(changes.items())]


def animals_count(row: SpeechTest) -> int | None:
    if row.family_count is not None:
        return row.family_count
    value = (row.metrics or {}).get("unique_count")
    return value if isinstance(value, int) else None


async def collect_report(
    session: AsyncSession, recipient: CareRecipient, days: int, lang: Lang, now: datetime
) -> ReportData:
    tz = ZoneInfo(recipient.timezone)
    end = now.astimezone(tz).date()
    start = end - timedelta(days=days - 1)
    since = datetime.combine(start, time.min, tz)
    rid = recipient.id

    data = ReportData(
        person=Person(
            full_name=recipient.full_name,
            display_name=recipient.display_name,
            birth_year=recipient.birth_year,
            education_years=recipient.education_years,
            reads_writes=recipient.reads_writes,
            wears_glasses=recipient.wears_glasses,
            hearing_aid=recipient.hearing_aid,
            support_level=recipient.support_level,
            timezone=recipient.timezone,
        ),
        lang=lang,
        start=start,
        end=end,
        generated_at=now,
        signals=signals_view(recipient, recipient.signals or {}, lang, now),
        education_limited=education_limits_level(recipient.education_years, recipient.reads_writes),
    )

    for row in await session.scalars(
        select(Questionnaire).where(Questionnaire.recipient_id == rid).order_by(Questionnaire.created_at)
    ):
        item = QuestionnaireRow(
            row.kind, row.created_at, row.score, row.valid, tuple(row.flags or ()), dict(row.answers or {})
        )
        {"iqcode16": data.iqcode, "iadl8": data.iadl, "gds15": data.gds}[row.kind].append(item)

    data.journal = [
        JournalRow(row.kind, row.occurred_at, row.note)
        for row in await session.scalars(
            select(JournalEntry)
            .where(JournalEntry.recipient_id == rid, JournalEntry.occurred_at >= since)
            .order_by(JournalEntry.occurred_at)
        )
    ]

    alerts = list(
        await session.scalars(
            select(Alert)
            .where(Alert.recipient_id == rid, Alert.created_at >= since)
            .order_by(Alert.created_at)
        )
    )
    data.events = [EventRow(a.kind, a.created_at) for a in alerts if a.kind in config.EVENT_KINDS]
    scans = await session.scalars(
        select(IdCardScan.created_at)
        .join(IdCard, IdCard.id == IdCardScan.card_id)
        .where(IdCard.recipient_id == rid, IdCardScan.kind == "view", IdCardScan.created_at >= since)
        .order_by(IdCardScan.created_at)
    )
    data.events += [EventRow("card_view", at) for at in scans]
    acute = {a.created_at.astimezone(tz).date() for a in alerts if a.kind == "acute_change"}
    acute |= {j.occurred_at.astimezone(tz).date() for j in data.journal if j.kind == "sudden_confusion"}
    data.acute_days = sorted(acute)

    reminders = list(
        await session.scalars(
            select(Reminder)
            .where(Reminder.recipient_id == rid, Reminder.active.is_(True))
            .order_by(Reminder.kind, Reminder.title)
        )
    )
    rows = [
        MedicationRow(
            kind=r.kind,
            title=r.title,
            dose_note=r.dose_note,
            drugs=tuple(
                (str(d.get("name", "")), d.get("dose")) for d in (r.drugs or []) if isinstance(d, dict)
            ),
            times=tuple(sorted(r.times)),
            days_of_week=tuple(sorted(r.days_of_week)),
            requires_confirmation=r.requires_confirmation,
        )
        for r in reminders
    ]
    data.reminders = rows
    data.medications = [r for r in rows if r.kind == "medication"]
    data.adherence_week, data.adherence_month = await adherence(session, rid, now, kind="medication")
    weeks: dict[date, list[int]] = defaultdict(lambda: [0, 0])
    for scheduled, status in await session.execute(
        select(ReminderEvent.scheduled_for, ReminderEvent.status)
        .join(Reminder, Reminder.id == ReminderEvent.reminder_id)
        .where(
            ReminderEvent.recipient_id == rid,
            Reminder.kind == "medication",
            Reminder.requires_confirmation.is_(True),
            ReminderEvent.status.in_(ADHERENCE_STATUSES),
            ReminderEvent.scheduled_for.between(since, now),
        )
    ):
        weeks[week_of(scheduled.astimezone(tz).date())][0 if status == "confirmed" else 1] += 1
    data.adherence_weeks = [
        WeekAdherence(week, confirmed, missed) for week, (confirmed, missed) in sorted(weeks.items())
    ][-config.REMINDER_WEEKS_MAX :]

    data.index = [
        IndexPoint(row.day, row.value, dict(row.domains or {}))
        for row in await session.scalars(
            select(IndexSnapshot)
            .where(IndexSnapshot.recipient_id == rid, IndexSnapshot.day >= start)
            .order_by(IndexSnapshot.day)
        )
    ]

    sessions = list(
        await session.execute(
            select(ElderSession.started_at, ElderSession.support_level, ElderSession.excluded_reason)
            .where(ElderSession.recipient_id == rid, ElderSession.started_at >= since)
            .order_by(ElderSession.started_at)
        )
    )
    before = await session.scalar(
        select(ElderSession.support_level)
        .where(ElderSession.recipient_id == rid, ElderSession.started_at < since)
        .order_by(ElderSession.started_at.desc())
        .limit(1)
    )
    changed = recipient.support_level_changed_at
    data.mode_changes = mode_changes(
        [(started.astimezone(tz).date(), level) for started, level, _ in sessions],
        before,
        changed.astimezone(tz).date() if changed else None,
        recipient.support_level,
        start,
    )
    excluded_ids = await session.execute(
        select(ElderSession.started_at, ElderSession.excluded_reason).where(
            ElderSession.recipient_id == rid,
            ElderSession.started_at >= since,
            ElderSession.excluded_from_index.is_(True),
        )
    )
    data.excluded = sorted(
        (ExcludedSession(started.astimezone(tz).date(), reason) for started, reason in excluded_ids),
        key=lambda e: e.day,
    )

    clocks = list(
        await session.scalars(
            select(ClockTest)
            .where(ClockTest.recipient_id == rid, ClockTest.created_at >= since)
            .order_by(ClockTest.created_at.desc(), ClockTest.id.desc())
            .limit(config.CLOCK_DRAWINGS_MAX)
        )
    )
    data.clock = [
        ClockRow(
            created_at=c.created_at,
            total=c.total,
            contour=c.contour,
            numbers=c.numbers,
            hands=c.hands,
            level=None if data.education_limited else c.level,
            findings=tuple(c.findings or ()),
            raw=c.raw,
            detected=c.detected or {},
        )
        for c in reversed(clocks)
    ]

    games = list(
        await session.execute(
            select(GameResult.game, GameResult.local_day, GameResult.metrics)
            .where(GameResult.recipient_id == rid, GameResult.local_day >= start)
            .order_by(GameResult.local_day, GameResult.finished_at)
        )
    )
    for game, day, metrics in games:
        if game == "orientation":
            wrong = tuple(w for w in metrics.get("wrong", []) if isinstance(w, str))
            data.checks.append(CheckRow(day, "orientation", metrics.get("score"), 5, wrong))
        elif game == "recall":
            data.checks.append(CheckRow(day, "recall", metrics.get("hits"), 3))
    data.game_weeks = weekly_medians(
        [(game, day, metrics) for game, day, metrics in games if game in DAILY_GAMES]
    )

    for test in await session.scalars(
        select(SpeechTest)
        .where(SpeechTest.recipient_id == rid, SpeechTest.created_at >= since)
        .order_by(SpeechTest.created_at)
    ):
        if test.task == "animals":
            day = test.created_at.astimezone(tz).date()
            data.checks.append(CheckRow(day, "animals", animals_count(test), None))
        else:
            metrics = dict(test.metrics or {})
            data.speech.append(SpeechRow(test.created_at, test.status, metrics, test.transcript))
    data.checks.sort(key=lambda c: (c.day, c.kind))
    return data


async def report_recipient(session: AsyncSession, rid: uuid.UUID) -> CareRecipient | None:
    return await session.get(CareRecipient, rid)
