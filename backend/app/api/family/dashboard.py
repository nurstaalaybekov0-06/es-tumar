"""Семья — данные кабинета: обзор одним запросом, индекс, тесты часов, игры, тревоги (ТЗ 6.1, 10.3).

Доступ только участникам круга; чужое — 404 (ТЗ 4.2).
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, time, timedelta
from typing import Annotated, Any, Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Query
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import CurrentUser, Member, Session, membership_for
from app.api.device import _checked_in_today
from app.api.family.signals import signals_view
from app.errors import AppError, not_found
from app.i18n.alerts import alert_text
from app.i18n.findings import Lang, level_text, render_finding
from app.models import (
    Alert,
    CareRecipient,
    ClockTest,
    Device,
    ElderSession,
    GameResult,
    IndexSnapshot,
    JournalEntry,
    Questionnaire,
    Reminder,
    ReminderEvent,
)
from app.models.enums import ALERT_KINDS, GAMES, JOURNAL_KINDS
from app.schemas.clock import Detected, FindingOut, ProcessOut, SubScore
from app.schemas.dashboard import (
    AlertOut,
    AlertPage,
    CheckMarkerOut,
    ClockTestDetail,
    ClockTestListItem,
    DomainOut,
    GameOut,
    IndexOut,
    IndexPointOut,
    LastClockOut,
    LastQuestionnaireOut,
    MedicationEventOut,
    MedicationOut,
    ObservationsSummaryOut,
    OverviewOut,
    RecipientHeaderOut,
    SessionContextOut,
    TestRequestedOut,
)
from app.services import signal_store
from app.services.index import registry as reg
from app.services.index.compute import index_label
from app.services.observations import config as obs_config

router = APIRouter(tags=["dashboard"])

CHECK_INTERVAL_DAYS = 28  # ежемесячная проверка: `test_due` после 28 дней (ТЗ 8.5)
TREND_DAYS = 28  # стрелка тренда — относительно значения 4 недели назад
UNREAD_SEVERITIES = ("warning", "critical")
UNREAD_LIMIT = 20
RECENT_ALERTS = 5
ALERT_PAGE_DEFAULT, ALERT_PAGE_MAX = 20, 100

AlertKind = Literal[ALERT_KINDS]  # type: ignore[valid-type]
GameKind = Literal[GAMES]  # type: ignore[valid-type]


async def _recipient(session: AsyncSession, rid: uuid.UUID) -> CareRecipient:
    recipient = await session.get(CareRecipient, rid)
    if recipient is None:
        raise not_found()
    return recipient


def _context(row: ElderSession | None) -> SessionContextOut | None:
    if row is None:
        return None
    return SessionContextOut(
        assisted=row.assisted,
        excluded_from_index=row.excluded_from_index,
        excluded_reason=row.excluded_reason,
    )


# --- тревоги ------------------------------------------------------------------------------------------


def _alert_out(alert: Alert, recipient: CareRecipient, lang: Lang) -> AlertOut:
    text = None
    if alert.kind in ("decline", "clock_drop"):
        payload = alert.payload or {}
        try:
            text = alert_text(
                alert.kind,
                lang,
                topic=payload.get("topic"),
                name=recipient.display_name,
                total=payload.get("total", ""),
            )
        except (KeyError, IndexError, ValueError):
            text = None
    return AlertOut(
        id=alert.id,
        kind=alert.kind,
        severity=alert.severity,
        created_at=alert.created_at,
        acknowledged_at=alert.acknowledged_at,
        acknowledged_by=alert.acknowledged_by,
        payload=alert.payload or {},
        text=text,
    )


def _cursor(moment: datetime, row_id: uuid.UUID) -> str:
    return f"{moment.astimezone(UTC).isoformat().replace('+00:00', 'Z')}~{row_id}"


def _parse_cursor(value: str) -> tuple[datetime, uuid.UUID | None]:
    stamp, separator, raw_id = value.partition("~")
    try:
        moment = datetime.fromisoformat(stamp)
        if moment.tzinfo is None:
            raise ValueError("missing offset")
        return moment.astimezone(UTC), uuid.UUID(raw_id) if separator else None
    except (ValueError, OverflowError):
        raise AppError(422, "VALIDATION_ERROR", "Invalid cursor") from None


@router.get("/recipients/{rid}/alerts", response_model=AlertPage)
async def list_alerts(
    rid: uuid.UUID,
    member: Member,
    session: Session,
    kind: AlertKind | None = None,
    limit: Annotated[int, Query(ge=1, le=ALERT_PAGE_MAX)] = ALERT_PAGE_DEFAULT,
    before: Annotated[str | None, Query(max_length=100)] = None,
    lang: Lang = "ru",
) -> AlertPage:
    recipient = await _recipient(session, rid)
    query = select(Alert).where(Alert.recipient_id == rid)
    if kind is not None:
        query = query.where(Alert.kind == kind)
    if before is not None:
        moment, row_id = _parse_cursor(before)
        if row_id is None:
            query = query.where(Alert.created_at < moment)
        else:
            query = query.where(
                or_(Alert.created_at < moment, and_(Alert.created_at == moment, Alert.id < row_id))
            )
    rows = list(
        await session.scalars(query.order_by(Alert.created_at.desc(), Alert.id.desc()).limit(limit + 1))
    )
    page = rows[:limit]
    return AlertPage(
        items=[_alert_out(a, recipient, lang) for a in page],
        next_before=_cursor(page[-1].created_at, page[-1].id) if len(rows) > limit else None,
    )


@router.post("/alerts/{alert_id}/ack", response_model=AlertOut)
async def ack_alert(alert_id: uuid.UUID, user: CurrentUser, session: Session, lang: Lang = "ru") -> AlertOut:
    """«Понятно». Повторное подтверждение не меняет время и автора первого."""
    alert = await session.get(Alert, alert_id, with_for_update=True)
    if alert is None:
        raise not_found()
    await membership_for(session, alert.recipient_id, user.id)
    if alert.acknowledged_at is None:
        alert.acknowledged_at = datetime.now(UTC)
        alert.acknowledged_by = user.id
    recipient = await _recipient(session, alert.recipient_id)
    out = _alert_out(alert, recipient, lang)
    await session.commit()
    return out


# --- индекс -------------------------------------------------------------------------------------------


def _domains(raw: dict | None) -> list[DomainOut]:
    raw = raw or {}
    return [
        DomainOut(key=key, z=float(raw[key]["z"]), label=raw[key]["label"])
        for key in reg.DOMAINS
        if isinstance(raw.get(key), dict) and "z" in raw[key] and "label" in raw[key]
    ]


def _point(row: IndexSnapshot) -> IndexPointOut:
    return IndexPointOut(
        day=row.day,
        value=row.value,
        label=index_label(row.value) if row.value is not None else None,
        baseline_ready=row.baseline_ready,
        domains=_domains(row.domains),
    )


async def _sessions_to_baseline(session: AsyncSession, recipient: CareRecipient) -> int:
    """Сколько ещё ежедневных занятий до готовой нормы (ТЗ 8.6.3).

    Первые 2 дня — привыкание, затем нужно 5 наблюдений.
    """
    query = (
        select(GameResult.local_day)
        .outerjoin(ElderSession, ElderSession.id == GameResult.session_id)
        .where(
            GameResult.recipient_id == recipient.id,
            GameResult.counts_for_index.is_(True),
            or_(ElderSession.id.is_(None), ElderSession.excluded_from_index.is_(False)),
        )
        .distinct()
        .order_by(GameResult.local_day)
    )
    if recipient.baseline_reset_at is not None:
        query = query.where(GameResult.started_at >= recipient.baseline_reset_at)
    days = list(await session.scalars(query))
    if not days:
        return reg.DAILY_WARMUP_DAYS + reg.DAILY_MIN_OBS
    warmup_end = days[0] + timedelta(days=reg.DAILY_WARMUP_DAYS)
    usable = sum(1 for d in days if d >= warmup_end)
    warm = len(days) - usable
    remaining = max(0, reg.DAILY_MIN_OBS - usable)
    if usable == 0:
        remaining += max(0, reg.DAILY_WARMUP_DAYS - warm)
    return remaining


async def _index(session: AsyncSession, recipient: CareRecipient, days: int, now: datetime) -> IndexOut:
    tz = ZoneInfo(recipient.timezone)
    today = now.astimezone(tz).date()
    since = today - timedelta(days=days - 1)
    rows = list(
        await session.scalars(
            select(IndexSnapshot)
            .where(
                IndexSnapshot.recipient_id == recipient.id,
                IndexSnapshot.day >= since,
                IndexSnapshot.day <= today,
            )
            .order_by(IndexSnapshot.day)
        )
    )
    clocks = await session.execute(
        select(ClockTest.id, ClockTest.created_at, ClockTest.total)
        .where(
            ClockTest.recipient_id == recipient.id,
            ClockTest.created_at >= datetime.combine(since, time.min, tz),
        )
        .order_by(ClockTest.created_at)
    )
    latest = rows[-1] if rows else None
    trend = None
    if latest is not None and latest.value is not None:
        earlier = await session.scalar(
            select(IndexSnapshot.value)
            .where(
                IndexSnapshot.recipient_id == recipient.id,
                IndexSnapshot.day <= latest.day - timedelta(days=TREND_DAYS),
                IndexSnapshot.value.is_not(None),
            )
            .order_by(IndexSnapshot.day.desc())
            .limit(1)
        )
        trend = round(latest.value - earlier, 1) if earlier is not None else None
    ready = bool(latest and latest.baseline_ready)
    return IndexOut(
        calculated=recipient.support_level != "supervised",
        baseline_ready=ready,
        sessions_to_baseline=0 if ready else await _sessions_to_baseline(session, recipient),
        value=latest.value if latest else None,
        label=index_label(latest.value) if latest and latest.value is not None else None,
        trend=trend,
        domains=_domains(latest.domains) if latest else [],
        points=[_point(r) for r in rows],
        checks=[
            CheckMarkerOut(day=created.astimezone(tz).date(), clock_test_id=cid, total=total)
            for cid, created, total in clocks.tuples()
        ],
        support_level_changed_at=recipient.support_level_changed_at,
    )


@router.get("/recipients/{rid}/index", response_model=IndexOut)
async def get_index(
    rid: uuid.UUID, member: Member, session: Session, days: Annotated[int, Query(ge=1, le=365)] = 90
) -> IndexOut:
    recipient = await _recipient(session, rid)
    return await _index(session, recipient, days, datetime.now(UTC))


# --- тесты часов и игры -------------------------------------------------------------------------------


async def _contexts(session: AsyncSession, ids: set[uuid.UUID | None]) -> dict[uuid.UUID, ElderSession]:
    wanted = {i for i in ids if i is not None}
    if not wanted:
        return {}
    return {s.id: s for s in await session.scalars(select(ElderSession).where(ElderSession.id.in_(wanted)))}


@router.get("/recipients/{rid}/clock-tests", response_model=list[ClockTestListItem])
async def list_clock_tests(rid: uuid.UUID, member: Member, session: Session) -> list[ClockTestListItem]:
    """Список без `raw` — он нужен только на странице теста."""
    rows = (
        await session.execute(
            select(
                ClockTest.id,
                ClockTest.session_id,
                ClockTest.created_at,
                ClockTest.total,
                ClockTest.contour,
                ClockTest.numbers,
                ClockTest.hands,
                ClockTest.level,
            )
            .where(ClockTest.recipient_id == rid)
            .order_by(ClockTest.created_at.desc(), ClockTest.id.desc())
        )
    ).all()
    contexts = await _contexts(session, {r.session_id for r in rows})
    return [
        ClockTestListItem(
            id=r.id,
            created_at=r.created_at,
            total=r.total,
            contour=r.contour,
            numbers=r.numbers,
            hands=r.hands,
            level=r.level,
            context=_context(contexts.get(r.session_id)) if r.session_id else None,
        )
        for r in rows
    ]


@router.get("/clock-tests/{test_id}", response_model=ClockTestDetail)
async def get_clock_test(
    test_id: uuid.UUID, user: CurrentUser, session: Session, lang: Lang = "ru"
) -> ClockTestDetail:
    row = await session.get(ClockTest, test_id)
    if row is None:
        raise not_found()
    await membership_for(session, row.recipient_id, user.id)
    recipient = await _recipient(session, row.recipient_id)
    if row.level is None:
        text, note = level_text("education_low", lang), None
    else:
        text = level_text(row.level, lang)
        note = level_text("education_unknown", lang) if recipient.education_years is None else None
    findings = [
        FindingOut(
            code=f["code"],
            severity=f["severity"],
            params=f.get("params") or {},
            text=render_finding(f["code"], f.get("params") or {}, lang),
        )
        for f in row.findings
    ]
    context = None
    if row.session_id is not None:
        context = _context(await session.get(ElderSession, row.session_id))
    return ClockTestDetail(
        id=row.id,
        created_at=row.created_at,
        total=row.total,
        contour=SubScore(score=row.contour, max=2),
        numbers=SubScore(score=row.numbers, max=4),
        hands=SubScore(score=row.hands, max=4),
        level=row.level,
        level_text=text,
        education_note=note,
        findings=findings,
        process=ProcessOut(**row.process),
        detected=Detected.model_validate(row.detected),
        model_version=row.model_version,
        raw=row.raw,
        context=context,
    )


@router.get("/recipients/{rid}/games", response_model=list[GameOut])
async def list_games(
    rid: uuid.UUID,
    member: Member,
    session: Session,
    days: Annotated[int, Query(ge=1, le=365)] = 90,
    game: GameKind | None = None,
) -> list[GameOut]:
    recipient = await _recipient(session, rid)
    since = datetime.now(ZoneInfo(recipient.timezone)).date() - timedelta(days=days - 1)
    query = select(GameResult).where(GameResult.recipient_id == rid, GameResult.local_day >= since)
    if game is not None:
        query = query.where(GameResult.game == game)
    rows = list(await session.scalars(query.order_by(GameResult.started_at.desc(), GameResult.id.desc())))
    contexts = await _contexts(session, {r.session_id for r in rows})
    return [
        GameOut(
            id=r.id,
            game=r.game,
            local_day=r.local_day,
            started_at=r.started_at,
            finished_at=r.finished_at,
            counts_for_index=r.counts_for_index,
            metrics=r.metrics,
            context=_context(contexts.get(r.session_id)) if r.session_id else None,
        )
        for r in rows
    ]


# --- просьба пройти проверку ----------------------------------------------------------------------------


@router.post("/recipients/{rid}/request-test", response_model=TestRequestedOut)
async def request_test(rid: uuid.UUID, member: Member, session: Session) -> TestRequestedOut:
    """«Попросить пройти тест»: на телефоне появится баннер проверки (ТЗ 8.5, `test_due`)."""
    recipient = await session.get(CareRecipient, rid, with_for_update=True)
    if recipient is None:
        raise not_found()
    if recipient.support_level == "supervised":
        raise AppError(409, "SESSIONS_DISABLED", "Tests are not used in the supervised mode")
    recipient.test_requested_at = datetime.now(UTC)
    out = TestRequestedOut(test_requested_at=recipient.test_requested_at)
    await session.commit()
    return out


# --- обзор ----------------------------------------------------------------------------------------------


def _percent(confirmed: int, total: int) -> int | None:
    return round(100 * confirmed / total) if total else None


async def _medication(session: AsyncSession, recipient: CareRecipient, now: datetime) -> MedicationOut:
    tz = ZoneInfo(recipient.timezone)
    start = datetime.combine(now.astimezone(tz).date(), time.min, tz)
    today = await session.execute(
        select(ReminderEvent.id, Reminder.title, ReminderEvent.scheduled_for, ReminderEvent.status)
        .join(Reminder, Reminder.id == ReminderEvent.reminder_id)
        .where(
            ReminderEvent.recipient_id == recipient.id,
            Reminder.kind == "medication",
            ReminderEvent.scheduled_for >= start,
            ReminderEvent.scheduled_for < start + timedelta(days=1),
        )
        .order_by(ReminderEvent.scheduled_for)
    )

    async def adherence(days: int) -> int | None:
        row = (
            await session.execute(
                select(
                    func.count().filter(ReminderEvent.status == "confirmed"),
                    func.count().filter(ReminderEvent.status.in_(("confirmed", "missed"))),
                )
                .join(Reminder, Reminder.id == ReminderEvent.reminder_id)
                .where(
                    ReminderEvent.recipient_id == recipient.id,
                    Reminder.kind == "medication",
                    ReminderEvent.scheduled_for >= now - timedelta(days=days),
                    ReminderEvent.scheduled_for <= now,
                )
            )
        ).one()
        return _percent(int(row[0] or 0), int(row[1] or 0))

    return MedicationOut(
        today=[
            MedicationEventOut(id=i, title=title, scheduled_for=at, status=status)
            for i, title, at, status in today.tuples()
        ],
        adherence_7d=await adherence(7),
        adherence_30d=await adherence(30),
    )


async def _next_check_in_days(session: AsyncSession, recipient: CareRecipient, now: datetime) -> int:
    if recipient.test_requested_at is not None:
        return 0
    last = await session.scalar(
        select(func.max(ElderSession.finished_at)).where(
            ElderSession.recipient_id == recipient.id,
            ElderSession.kind == "screening",
            ElderSession.finished_at.is_not(None),
        )
    )
    if last is None:
        return 0
    return max(0, CHECK_INTERVAL_DAYS - (now - last).days)


async def _observations(
    session: AsyncSession, recipient: CareRecipient, now: datetime
) -> ObservationsSummaryOut:
    last = await session.scalar(
        select(Questionnaire)
        .where(Questionnaire.recipient_id == recipient.id, Questionnaire.kind == "iqcode16")
        .order_by(Questionnaire.created_at.desc(), Questionnaire.id.desc())
        .limit(1)
    )
    counted = await session.execute(
        select(JournalEntry.kind, func.count())
        .where(
            JournalEntry.recipient_id == recipient.id,
            JournalEntry.occurred_at.between(now - timedelta(days=obs_config.JOURNAL_COUNT_DAYS), now),
        )
        .group_by(JournalEntry.kind)
    )
    next_in = 0
    if last is not None:
        next_in = max(0, obs_config.QUESTIONNAIRE_INTERVAL_DAYS - (now - last.created_at).days)
    return ObservationsSummaryOut(
        last_iqcode=LastQuestionnaireOut(
            id=last.id, created_at=last.created_at, score=last.score, valid=last.valid, flags=list(last.flags)
        )
        if last is not None
        else None,
        next_questionnaire_in_days=next_in,
        journal_counts_30d=dict.fromkeys(JOURNAL_KINDS, 0) | {k: n for k, n in counted.tuples()},
    )


@router.get("/recipients/{rid}/overview", response_model=OverviewOut)
async def overview(rid: uuid.UUID, member: Member, session: Session, lang: Lang = "ru") -> OverviewOut:
    """Всё для главного экрана кабинета одним запросом (ТЗ 6.1)."""
    recipient = await _recipient(session, rid)
    now = datetime.now(UTC)
    active_devices = await session.scalar(
        select(func.count()).where(Device.recipient_id == rid, Device.revoked_at.is_(None))
    )
    unread = list(
        await session.scalars(
            select(Alert)
            .where(
                Alert.recipient_id == rid,
                Alert.acknowledged_at.is_(None),
                Alert.severity.in_(UNREAD_SEVERITIES),
            )
            .order_by(Alert.created_at.desc(), Alert.id.desc())
            .limit(UNREAD_LIMIT)
        )
    )
    recent = list(
        await session.scalars(
            select(Alert)
            .where(Alert.recipient_id == rid)
            .order_by(Alert.created_at.desc(), Alert.id.desc())
            .limit(RECENT_ALERTS)
        )
    )
    last_clock = (
        await session.execute(
            select(ClockTest.id, ClockTest.created_at, ClockTest.total, ClockTest.level)
            .where(ClockTest.recipient_id == rid)
            .order_by(ClockTest.created_at.desc(), ClockTest.id.desc())
            .limit(1)
        )
    ).first()
    stored: dict[str, Any] = recipient.signals or {}
    if not stored.get("level"):
        stored = (await signal_store.compute(session, recipient, now)).to_json(now)
    return OverviewOut(
        recipient=RecipientHeaderOut(
            id=recipient.id,
            display_name=recipient.display_name,
            full_name=recipient.full_name,
            support_level=recipient.support_level,
            role=member.role,
            last_seen_at=recipient.last_seen_at,
            active_devices=int(active_devices or 0),
            last_location_at=recipient.last_location_at,
            checkin_enabled=recipient.checkin_enabled,
            last_checkin_at=recipient.last_checkin_at,
            checked_in_today=_checked_in_today(recipient, now),
        ),
        signals=signals_view(recipient, stored, lang),
        unread_alerts=[_alert_out(a, recipient, lang) for a in unread],
        index=await _index(session, recipient, 90, now),
        medication=await _medication(session, recipient, now),
        last_clock_test=LastClockOut(
            id=last_clock.id, created_at=last_clock.created_at, total=last_clock.total, level=last_clock.level
        )
        if last_clock is not None
        else None,
        next_check_in_days=await _next_check_in_days(session, recipient, now),
        test_requested_at=recipient.test_requested_at,
        observations=await _observations(session, recipient, now),
        recent_alerts=[_alert_out(a, recipient, lang) for a in recent],
    )
