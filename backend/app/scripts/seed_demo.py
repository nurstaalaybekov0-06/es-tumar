"""Демо-данные (ТЗ 8.13).

    python -m app.scripts.seed_demo --email demo@es.kg --password "$DEMO_PASSWORD" --days 120 [--reset]

Создаёт пользователя семьи (Supabase Admin API; без ключей — локальный режим, QUESTION-12),
подопечного «Апа» и историю за `--days` дней с фиксированным seed: стабильные игры, затем снижение
за последние 35 дней, 5 ежемесячных проверок (часы 10/10/9/8/6), наблюдения семьи, напоминания,
тревоги, геоточки. Затем пересчитывает индекс за все дни, прогоняет правила (как ежедневный тик
в 20:00) и сигналы. Telegram не отправляется.
"""

from __future__ import annotations

import argparse
import asyncio
import logging
import math
import random
import sys
import time as clock
import uuid
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Protocol
from zoneinfo import ZoneInfo

import httpx
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.config import Settings, get_settings
from app.models import (
    Alert,
    CareCircleMember,
    CareRecipient,
    ClockTest,
    ElderSession,
    FamilyMessage,
    GameResult,
    IdCard,
    IdCardScan,
    JournalEntry,
    LocationPing,
    Profile,
    Questionnaire,
    Relative,
    Reminder,
    ReminderEvent,
)
from app.security import new_token
from app.services.clock.recognizer import LabelHintRecognizer
from app.services.clock.scorer import score_clock
from app.services.clock.synthetic import ClockSpec, HandSpec, make_clock
from app.services.clock.thumbnail import clock_thumbnail
from app.services.index.store import recompute_day, run_rules
from app.services.observations import config as obs_config
from app.services.observations.iadl import iadl_flags, score_iadl
from app.services.observations.iqcode import iqcode_flags, score_iqcode
from app.services.signal_store import refresh_signals

logger = logging.getLogger("seed_demo")

SEED = 20261130
TZ_NAME = "Asia/Bishkek"
TZ = ZoneInfo(TZ_NAME)
DEMO_FULL_NAME = "Бурул Демо"
FAMILY_NAME = "Нурлан (демо)"
HOME_LAT, HOME_LNG = 42.8746, 74.5698  # Бишкек
GAMES_SHARE = 0.85  # игры в ~85 % дней
DECLINE_DAYS = 35  # дни −35…0 — линейное ухудшение
DECLINE_SD = 1.8  # до −1.8 SD к сегодняшнему дню
CHECK_DAYS = (-118, -89, -60, -31, -2)
RECALL_HITS = (3, 3, 3, 2, 1)
ORIENTATION = (5, 5, 5, 4, 3)
ORIENTATION_WRONG: tuple[list[str], ...] = ([], [], [], ["season"], ["season", "part_of_day"])
GDS_SCORES = {-89: 2, -2: 4}
IQCODE = {-118: 1, -28: 4, -1: 7}  # число пунктов «немного хуже» (4) при остальных 3: 3.06 → 3.25 → 3.44
IQCODE_WORSE_ORDER = ("2", "3", "6", "7", "14", "13", "5")
ADHERENCE_EARLY, ADHERENCE_LATE, LATE_DAYS = 0.95, 0.72, 28

_H, _M = HandSpec(335.0, 0.5), HandSpec(60.0, 0.75)
CLOCKS: tuple[ClockSpec, ...] = (
    ClockSpec(seed=11),  # 10
    ClockSpec(seed=12, pause_range_s=(0.6, 3.2)),  # 10
    ClockSpec(
        seed=13, hands=(HandSpec(352.0, 0.5), _M), pause_range_s=(0.8, 3.8)
    ),  # 9: часовая с лёгкой ошибкой
    ClockSpec(  # 8: два числа за кругом и одинаковые стрелки
        seed=14,
        radius_overrides={2: 1.35, 7: 1.35},
        hands=(HandSpec(335, 0.65), HandSpec(60, 0.65)),
        pause_range_s=(1.0, 4.5),
        latency_hands_ms=6000.0,
    ),
    ClockSpec(  # 6: нет 4 и 9, минутная на «10»
        seed=15,
        missing=frozenset({4, 9}),
        hands=(_H, HandSpec(300.0, 0.75)),
        pause_range_s=(1.5, 6.0),
        latency_hands_ms=9000.0,
    ),
)
CLOCK_TOTALS = (10, 10, 9, 8, 6)


# --- пользователь семьи ------------------------------------------------------------------------------


class AuthAdmin(Protocol):
    async def ensure_user(self, email: str, password: str, full_name: str) -> uuid.UUID: ...


class LocalAuthAdmin:
    """Без ключей Supabase: детерминированный id по почте. Войти через Supabase им нельзя (QUESTION-12)."""

    async def ensure_user(self, email: str, password: str, full_name: str) -> uuid.UUID:
        return uuid.uuid5(uuid.NAMESPACE_URL, f"es-demo:{email.strip().lower()}")


class SupabaseAuthAdmin:
    """Supabase Admin API: создать подтверждённого пользователя или найти существующего по почте."""

    def __init__(self, supabase_url: str, secret_key: str, client: httpx.AsyncClient | None = None) -> None:
        self._base = f"{supabase_url.rstrip('/')}/auth/v1/admin/users"
        self._headers = {"apikey": secret_key, "Authorization": f"Bearer {secret_key}"}
        self._client = client

    async def ensure_user(self, email: str, password: str, full_name: str) -> uuid.UUID:
        async with self._client_ctx() as client:
            body = {
                "email": email,
                "password": password,
                "email_confirm": True,
                "user_metadata": {"full_name": full_name},
            }
            created = await client.post(self._base, json=body, headers=self._headers)
            if created.status_code in (200, 201):
                return uuid.UUID(created.json()["id"])
            if created.status_code not in (409, 422):
                created.raise_for_status()
            page = 1
            while True:  # уже есть — ищем по почте постранично
                listed = await client.get(
                    self._base, params={"page": page, "per_page": 200}, headers=self._headers
                )
                listed.raise_for_status()
                users = listed.json().get("users", [])
                for user in users:
                    if str(user.get("email", "")).lower() == email.lower():
                        return uuid.UUID(user["id"])
                if len(users) < 200:
                    raise RuntimeError("Supabase user exists but was not found by email")
                page += 1

    def _client_ctx(self) -> httpx.AsyncClient:
        return self._client if self._client is not None else httpx.AsyncClient(timeout=15)


def admin_for(settings: Settings) -> AuthAdmin:
    if settings.SUPABASE_URL and settings.SUPABASE_SECRET_KEY:
        return SupabaseAuthAdmin(settings.SUPABASE_URL, settings.SUPABASE_SECRET_KEY)
    # TODO(QUESTION-12): локальный режим — без Supabase войти демо-пользователем нельзя.
    logger.warning("SUPABASE_URL/SUPABASE_SECRET_KEY not set: local demo user id, Supabase login unavailable")
    return LocalAuthAdmin()


# --- генерация ----------------------------------------------------------------------------------------


@dataclass
class DemoResult:
    user_id: uuid.UUID
    recipient_id: uuid.UUID
    created: bool
    seconds: float = 0.0


def at(day: date, hour: int, minute: int = 0) -> datetime:
    return datetime.combine(day, time(hour, minute), tzinfo=TZ)


def decline_z(offset: int) -> float:
    """z-сдвиг метрики: 0 до дня −35, затем линейно до −1.8 к сегодняшнему дню."""
    if offset < -DECLINE_DAYS:
        return 0.0
    return -DECLINE_SD * (offset + DECLINE_DAYS) / DECLINE_DAYS


def game_metrics(rng: random.Random, z: float) -> dict[str, dict]:
    """Метрики трёх ежедневных игр: норма с шумом, ухудшение `z` в SD (знак по направлению метрики)."""

    def noisy(sd: float) -> float:
        return rng.gauss(0, sd * 0.8)

    span = max(2, min(9, round(5.5 + 0.5 * z + noisy(0.5))))
    rt = math.exp(math.log(820) - 0.05 * z + noisy(0.05))
    moves = max(6, round(6 / min(0.98, max(0.3, 0.72 + 0.05 * z + noisy(0.05)))))
    pairs_ms = math.exp(math.log(68_000) - 0.05 * z + noisy(0.05))
    trail_ms = math.exp(math.log(41_000) - 0.05 * z + noisy(0.05))
    return {
        "sequence": {
            "span": span,
            "errors": 2,
            "mean_inter_tap_ms": round(rt, 1),
            "duration_ms": int(span * 9000 + rt * 4),
        },
        "pairs": {
            "moves": moves,
            "efficiency": round(6 / moves, 4),
            "perseverative_errors": min(moves - 6, max(0, round(-z))),
            "duration_ms": int(pairs_ms),
        },
        "trail": {
            "duration_ms": int(trail_ms),
            "errors": max(0, round(-z + noisy(0.4))),
            "mean_inter_tap_ms": round(trail_ms / 10, 1),
            "layout_id": rng.randrange(10),
        },
    }


def local_today(now: datetime) -> date:
    return now.astimezone(TZ).date()


async def _existing(session: AsyncSession, user_id: uuid.UUID) -> list[uuid.UUID]:
    return list(
        await session.scalars(
            select(CareRecipient.id).where(
                CareRecipient.created_by == user_id, CareRecipient.full_name == DEMO_FULL_NAME
            )
        )
    )


async def seed_demo(
    sessionmaker: async_sessionmaker[AsyncSession],
    *,
    email: str,
    password: str,
    days: int = 120,
    reset: bool = False,
    admin: AuthAdmin,
    now: datetime | None = None,
    seed: int = SEED,
) -> DemoResult:
    started = clock.monotonic()
    if days < 120:
        raise ValueError("--days must be at least 120: the scenario uses checks on day −118")
    now = now or datetime.now(UTC)
    rng = random.Random(seed)  # noqa: S311 — демо-данные, не криптография
    user_id = await admin.ensure_user(email, password, FAMILY_NAME)
    async with sessionmaker() as session:
        await session.execute(
            insert(Profile)
            .values(id=user_id, full_name=FAMILY_NAME, locale="ru")
            .on_conflict_do_update(
                index_elements=[Profile.id], set_={"full_name": FAMILY_NAME, "locale": "ru"}
            )
        )
        existing = await _existing(session, user_id)
        if existing and not reset:
            await session.commit()
            return DemoResult(user_id, existing[0], created=False, seconds=clock.monotonic() - started)
        if existing:
            await session.execute(delete(CareRecipient).where(CareRecipient.id.in_(existing)))
        rid = await _build(session, rng, user_id, days, now)
        await session.commit()
    return DemoResult(user_id, rid, created=True, seconds=clock.monotonic() - started)


async def _build(
    session: AsyncSession, rng: random.Random, user_id: uuid.UUID, days: int, now: datetime
) -> uuid.UUID:
    today = local_today(now)
    start_day = today - timedelta(days=days)
    last_ping = now - timedelta(minutes=10)
    recipient = CareRecipient(
        display_name="Апа",
        full_name=DEMO_FULL_NAME,
        birth_year=1952,
        locale="ky",
        timezone=TZ_NAME,
        grammatical_gender="f",
        education_years=10,
        reads_writes=True,
        wears_glasses=True,
        hearing_aid=False,
        support_level="independent",
        home_address="Бишкек, ул. Токтогула, 100",
        home_lat=HOME_LAT,
        home_lng=HOME_LNG,
        safe_zone_radius_m=500,
        safe_zone_enabled=True,
        geofence_state="inside",
        fall_detection_enabled=True,
        checkin_enabled=True,
        checkin_deadline=time(11, 0),
        consent_at=at(start_day, 9),
        consent_by=user_id,
        created_by=user_id,
        created_at=at(start_day, 9),
        last_seen_at=last_ping,
        last_lat=HOME_LAT + 0.0003,
        last_lng=HOME_LNG - 0.0002,
        last_location_at=last_ping,
    )
    session.add(recipient)
    await session.flush()
    rid = recipient.id
    session.add(CareCircleMember(recipient_id=rid, user_id=user_id, role="owner", relation="сын"))

    nurlan = Relative(
        recipient_id=rid,
        name="Нурлан",
        relation="уулу / сын",
        phone="+996 555 000 001",
        is_emergency=True,
        consent_confirmed=True,
        sort_order=0,
        created_by=user_id,
    )
    aiperi = Relative(
        recipient_id=rid,
        name="Айпери",
        relation="небереси / внучка",
        phone="+996 555 000 002",
        is_emergency=False,
        consent_confirmed=True,
        sort_order=1,
        created_by=user_id,
    )
    session.add_all([nurlan, aiperi])
    await session.flush()

    await _reminders(session, rng, rid, user_id, start_day, today, now)
    await _history(session, rng, rid, start_day, today, now)
    _observations(session, rid, user_id, today)
    _journal(session, rid, user_id, today)
    _alerts_and_places(session, rid, today, now)

    session.add(
        FamilyMessage(
            recipient_id=rid,
            author=user_id,
            kind="day_note",
            text="Бүгүн саат 15:00дө Айпери келет",
            show_from=min(now, at(today, 8)),
            show_until=at(today + timedelta(days=1), 0),
            created_at=min(now, at(today, 8)),
        )
    )
    card = IdCard(
        recipient_id=rid,
        token=new_token(16),
        shown_name="Апа",
        phone_relative_ids=[nurlan.id],
        show_memory_line=False,
        created_by=user_id,
        created_at=at(start_day, 10),
        last_scanned_at=at(today - timedelta(days=20), 17, 40),
    )
    session.add(card)
    await session.flush()
    session.add(
        IdCardScan(
            card_id=card.id,
            kind="view",
            lat=HOME_LAT + 0.004,
            lng=HOME_LNG + 0.003,
            accuracy_m=25,
            created_at=at(today - timedelta(days=20), 17, 40),
        )
    )
    await session.flush()

    # Индекс за все дни и правила — как ежедневный тик в 20:00 (ТЗ 8.6.3).
    for offset in range(-days, 1):
        day = today + timedelta(days=offset)
        await recompute_day(session, rid, day)
        for alert in await run_rules(session, rid, day):
            alert.created_at = min(at(day, 20), now)
        await session.flush()
    await refresh_signals(session, rid, now)  # сообщения в Telegram не отправляем
    return rid


async def _reminders(
    session: AsyncSession,
    rng: random.Random,
    rid: uuid.UUID,
    user_id: uuid.UUID,
    start: date,
    today: date,
    now: datetime,
) -> None:
    morning = Reminder(
        recipient_id=rid,
        kind="medication",
        title="Эртең мененки дары",
        drugs=[{"name": "Амлодипин", "dose": "5 мг"}, {"name": "Метформин", "dose": "500 мг"}],
        times=["08:00"],
        created_by=user_id,
        created_at=at(start, 9),
    )
    evening = Reminder(
        recipient_id=rid,
        kind="medication",
        title="Кечки дары",
        times=["20:00"],
        created_by=user_id,
        created_at=at(start, 9),
    )
    water = Reminder(
        recipient_id=rid,
        kind="water",
        title="Суу",
        times=["12:00"],
        created_by=user_id,
        created_at=at(start, 9),
    )
    session.add_all([morning, evening, water])
    await session.flush()
    late_from = today - timedelta(days=LATE_DAYS)
    day = start
    while day <= today:
        for reminder, hour in ((morning, 8), (water, 12), (evening, 20)):
            when = at(day, hour)
            if when > now:
                status, confirmed = "pending", None
            else:
                share = ADHERENCE_LATE if day > late_from else ADHERENCE_EARLY
                ok = rng.random() < share
                status = "confirmed" if ok else "missed"
                confirmed = when + timedelta(minutes=rng.randint(2, 25)) if ok else None
            event = ReminderEvent(
                reminder_id=reminder.id,
                recipient_id=rid,
                scheduled_for=when,
                status=status,
                notified_at=when if when <= now else None,
                confirmed_at=confirmed,
                confirmed_by="elder" if confirmed else None,
                escalated_at=when + timedelta(minutes=30) if status == "missed" else None,
            )
            session.add(event)
            if status == "missed" and reminder.kind == "medication" and day > today - timedelta(days=14):
                await session.flush()
                session.add(
                    Alert(
                        recipient_id=rid,
                        kind="missed_reminder",
                        severity="warning",
                        payload={
                            "reminder_event_id": str(event.id),
                            "title": reminder.title,
                            "time": f"{hour:02d}:00",
                        },
                        created_at=when + timedelta(minutes=30),
                        acknowledged_at=when + timedelta(hours=2),
                    )
                )
        day += timedelta(days=1)
    await session.flush()


async def _history(
    session: AsyncSession, rng: random.Random, rid: uuid.UUID, start: date, today: date, now: datetime
) -> None:
    recognizer = LabelHintRecognizer()
    check_index = {today + timedelta(days=o): i for i, o in enumerate(CHECK_DAYS)}
    day = start
    while day <= today:
        offset = (day - today).days
        if day in check_index:
            await _monthly_check(session, rng, rid, day, check_index[day], recognizer, now)
        play_at = min(at(day, 10, rng.randint(0, 40)), now - timedelta(minutes=30))
        if play_at.astimezone(TZ).date() == day and rng.random() < GAMES_SHARE:
            daily = ElderSession(
                recipient_id=rid,
                kind="daily",
                started_at=play_at,
                finished_at=play_at + timedelta(minutes=9),
                support_level="independent",
                context={"feeling": "good"},
                steps={"games": 3},
            )
            session.add(daily)
            await session.flush()
            moment = play_at
            for game, metrics in game_metrics(rng, decline_z(offset)).items():
                finished = moment + timedelta(milliseconds=metrics["duration_ms"])
                session.add(
                    GameResult(
                        recipient_id=rid,
                        session_id=daily.id,
                        game=game,
                        counts_for_index=True,
                        metrics=metrics,
                        started_at=moment,
                        finished_at=finished,
                        local_day=day,
                    )
                )
                moment = finished + timedelta(seconds=20)
        day += timedelta(days=1)
    await session.flush()


async def _monthly_check(
    session: AsyncSession,
    rng: random.Random,
    rid: uuid.UUID,
    day: date,
    i: int,
    recognizer: LabelHintRecognizer,
    now: datetime,
) -> None:
    started = min(at(day, 11), now - timedelta(hours=1))
    check = ElderSession(
        recipient_id=rid,
        kind="screening",
        started_at=started,
        finished_at=started + timedelta(minutes=12),
        support_level="independent",
        context={"feeling": "good"},
        steps={"clock": True, "recall": True, "orientation": True},
    )
    session.add(check)
    await session.flush()
    drawing = make_clock(CLOCKS[i])
    result = score_clock(drawing, recognizer, "ru", 10, True)
    if result.total != CLOCK_TOTALS[i]:
        raise RuntimeError(f"demo clock {i}: expected {CLOCK_TOTALS[i]}, got {result.total}")
    session.add(
        ClockTest(
            recipient_id=rid,
            session_id=check.id,
            raw=drawing.model_dump(by_alias=True, mode="json"),
            thumbnail=clock_thumbnail(drawing),
            total=result.total,
            contour=result.contour.score,
            numbers=result.numbers.score,
            hands=result.hands.score,
            level=result.level,
            findings=[f.model_dump(mode="json") for f in result.findings],
            process=result.process.model_dump(mode="json"),
            detected=result.detected.model_dump(mode="json"),
            model_version=result.model_version,
            created_at=started + timedelta(minutes=2),
        )
    )
    recall_at = started + timedelta(minutes=6)
    session.add(
        GameResult(
            recipient_id=rid,
            session_id=check.id,
            game="recall",
            counts_for_index=True,
            metrics={"hits": RECALL_HITS[i], "duration_ms": 9000 + 1500 * (3 - RECALL_HITS[i])},
            started_at=recall_at,
            finished_at=recall_at + timedelta(seconds=20),
            local_day=day,
        )
    )
    orient_at = started + timedelta(minutes=8)
    session.add(
        GameResult(
            recipient_id=rid,
            session_id=check.id,
            game="orientation",
            counts_for_index=True,
            metrics={
                "score": ORIENTATION[i],
                "wrong": ORIENTATION_WRONG[i],
                "answer_ms": [2500 + rng.randint(0, 1500) + 1500 * (5 - ORIENTATION[i]) for _ in range(5)],
            },
            started_at=orient_at,
            finished_at=orient_at + timedelta(seconds=40),
            local_day=day,
        )
    )
    offset = CHECK_DAYS[i]
    if offset in GDS_SCORES:
        score = GDS_SCORES[offset]
        answers = {str(n): ("yes" if n <= score else "no") for n in range(1, 16)}
        session.add(
            Questionnaire(
                recipient_id=rid,
                kind="gds15",
                respondent="elder",
                session_id=check.id,
                answers=answers,
                score=float(score),
                valid=True,
                flags=[],
                created_at=started + timedelta(minutes=10),
            )
        )


def _iqcode_answers(worse: int) -> dict[str, int]:
    marked = set(IQCODE_WORSE_ORDER[:worse])
    return {k: 4 if k in marked else 3 for k in obs_config.IQCODE_ITEMS}


def _observations(session: AsyncSession, rid: uuid.UUID, user_id: uuid.UUID, today: date) -> None:
    previous = None
    for offset, worse in sorted(IQCODE.items()):
        answers = _iqcode_answers(worse)
        result = score_iqcode(answers)
        session.add(
            Questionnaire(
                recipient_id=rid,
                kind="iqcode16",
                respondent="family",
                answered_by=user_id,
                answers=answers,
                score=result.score,
                valid=result.valid,
                flags=iqcode_flags(result, previous),
                created_at=at(today + timedelta(days=offset), 19),
            )
        )
        previous = result
    before = {a: "self" for a in obs_config.IADL_AREAS} | {"cooking": "never"}
    after = before | {"money": "light_help"}
    for offset, answers, prev in ((-118, before, None), (-1, after, before)):
        session.add(
            Questionnaire(
                recipient_id=rid,
                kind="iadl8",
                respondent="family",
                answered_by=user_id,
                answers=answers,
                score=float(score_iadl(answers).independent_count),
                valid=True,
                flags=iadl_flags(answers, prev),
                created_at=at(today + timedelta(days=offset), 19, 10),
            )
        )


JOURNAL: tuple[tuple[str, int, int, str | None], ...] = (
    ("repeats_questions", -27, 18, None),
    ("repeats_questions", -21, 13, None),
    ("repeats_questions", -14, 19, "Три раза спросила, какой сегодня день"),
    ("repeats_questions", -8, 12, None),
    ("repeats_questions", -2, 18, None),
    ("left_stove_gas", -12, 14, "Чайник выкипел"),
    ("got_lost", -3, 16, "Не нашла дорогу от рынка, позвонила соседка"),
    ("day_night", -18, 9, None),
    ("day_night", -6, 9, "Не спала до 3 ночи"),
)


def _journal(session: AsyncSession, rid: uuid.UUID, user_id: uuid.UUID, today: date) -> None:
    for kind, offset, hour, note in JOURNAL:
        session.add(
            JournalEntry(
                recipient_id=rid,
                author=user_id,
                kind=kind,
                occurred_at=at(today + timedelta(days=offset), hour, 20),
                note=note,
                created_at=at(today + timedelta(days=offset), hour, 45),
            )
        )


def _pings(now: datetime) -> Iterable[tuple[datetime, float, float]]:
    rng = random.Random(SEED + 1)  # noqa: S311 — демо-данные, не криптография
    moment = now - timedelta(hours=24)
    while moment < now - timedelta(minutes=10):
        yield moment, HOME_LAT + rng.uniform(-0.0008, 0.0008), HOME_LNG + rng.uniform(-0.0008, 0.0008)
        moment += timedelta(minutes=20)
    yield now - timedelta(minutes=10), HOME_LAT + 0.0003, HOME_LNG - 0.0002


def _alerts_and_places(session: AsyncSession, rid: uuid.UUID, today: date, now: datetime) -> None:
    fall_at = at(today - timedelta(days=10), 11, 32)
    session.add(
        Alert(
            recipient_id=rid,
            kind="fall",
            severity="info",
            created_at=fall_at,
            acknowledged_at=fall_at + timedelta(minutes=20),
            payload={"response": "confirmed_ok", "peak_g": 2.9},
        )
    )
    exit_at = at(today - timedelta(days=3), 16, 5)
    away = (HOME_LAT + 0.0071, HOME_LNG + 0.0036)
    session.add(
        Alert(
            recipient_id=rid,
            kind="geofence_exit",
            severity="warning",
            created_at=exit_at,
            acknowledged_at=exit_at + timedelta(minutes=12),
            payload={"lat": away[0], "lng": away[1], "accuracy": 18, "dist_m": 850},
        )
    )
    session.add(
        Alert(
            recipient_id=rid,
            kind="geofence_return",
            severity="info",
            created_at=exit_at + timedelta(minutes=40),
            payload={"lat": HOME_LAT, "lng": HOME_LNG, "accuracy": 15},
        )
    )
    for moment, lat, lng in _pings(now):
        session.add(LocationPing(recipient_id=rid, lat=lat, lng=lng, accuracy_m=20, created_at=moment))


# --- запуск -------------------------------------------------------------------------------------------


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="python -m app.scripts.seed_demo", description=__doc__.split("\n\n")[0]
    )
    parser.add_argument("--email", required=True)
    parser.add_argument("--password", required=True)
    parser.add_argument("--days", type=int, default=120)
    parser.add_argument("--reset", action="store_true", help="удалить демо-подопечного и создать заново")
    return parser.parse_args(argv)


async def _main(args: argparse.Namespace) -> DemoResult:
    settings = get_settings()
    engine = create_async_engine(settings.DATABASE_URL)
    try:
        return await seed_demo(
            async_sessionmaker(engine, expire_on_commit=False),
            email=args.email,
            password=args.password,
            days=args.days,
            reset=args.reset,
            admin=admin_for(settings),
        )
    finally:
        await engine.dispose()


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    result = asyncio.run(_main(parse_args(argv)))
    if result.created:
        print(
            f"Демо готово за {result.seconds:.1f} с: подопечный {result.recipient_id}, "
            f"пользователь {result.user_id}"
        )
    else:
        print(f"Демо уже есть: подопечный {result.recipient_id}. Чтобы пересоздать — добавьте --reset")
    return 0


if __name__ == "__main__":
    sys.exit(main())
