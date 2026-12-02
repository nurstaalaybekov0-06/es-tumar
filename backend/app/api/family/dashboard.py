"""Семья — данные кабинета: обзор одним запросом, индекс, тесты часов, игры, тревоги (ТЗ 6.1, 10.3).

Доступ только участникам круга; чужое — 404 (ТЗ 4.2).
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, time, timedelta
from typing import Annotated, Any, Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Query
from pydantic import ValidationError
from sqlalchemy import and_, case, func, select, tuple_, union_all
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import load_only
from starlette.concurrency import run_in_threadpool

from app.api.deps import CurrentUser, Member, Session
from app.api.device import _checked_in_today
from app.api.family.signals import signals_view
from app.errors import AppError, not_found
from app.i18n.alerts import alert_text
from app.i18n.findings import Lang, level_text, render_finding
from app.models import (
    Alert,
    CareCircleMember,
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
from app.services.clock.scorer import education_limits_level
from app.services.clock.thumbnail import clock_thumbnail
from app.services.clock.types import ClockInput
from app.services.dashboard import sessions_to_baseline
from app.services.index.compute import index_label
from app.services.index.registry import DOMAINS
from app.services.observations import config as obs_config
from app.services.sessions import next_check_in_days

router = APIRouter(tags=["dashboard"])

TREND_DAYS = 28  # стрелка тренда — относительно значения 4 недели назад
DEFAULT_INDEX_DAYS = 90
UNREAD_SEVERITIES = ("warning", "critical")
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


def _level(row_level: str | None, recipient: CareRecipient) -> str | None:
    if education_limits_level(recipient.education_years, recipient.reads_writes):
        return None
    return row_level


# Исторические рисунки до добавления thumbnail готовим при чтении.
_LEGACY_DRAWING = case((ClockTest.thumbnail.is_(None), ClockTest.raw)).label("legacy_drawing")


async def _thumbnail(thumbnail: str | None, legacy_drawing: dict | None) -> str | None:
    if thumbnail is not None or not legacy_drawing:
        return thumbnail
    try:
        drawing = ClockInput.model_validate(legacy_drawing)
    except ValidationError:
        return None
    return await run_in_threadpool(clock_thumbnail, drawing)


# --- тревоги ------------------------------------------------------------------------------------------


def _alert_out(alert: Alert, recipient: CareRecipient, lang: Lang) -> AlertOut:
    text = None
    payload = alert.payload or {}
    if alert.kind == "decline" or (alert.kind == "clock_drop" and payload.get("total") is not None):
        text = alert_text(
            alert.kind,
            lang,
            topic=payload.get("topic"),
            name=recipient.display_name,
            total=payload.get("total"),
        )
    return AlertOut(
        id=alert.id,
        kind=alert.kind,
        severity=alert.severity,
        created_at=alert.created_at,
        acknowledged_at=alert.acknowledged_at,
        acknowledged_by=alert.acknowledged_by,
        payload=payload,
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
            query = query.where(tuple_(Alert.created_at, Alert.id) < (moment, row_id))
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
    row = (
        await session.execute(
            select(Alert, CareRecipient)
            .join(CareRecipient, CareRecipient.id == Alert.recipient_id)
            .join(CareCircleMember, CareCircleMember.recipient_id == Alert.recipient_id)
            .where(Alert.id == alert_id, CareCircleMember.user_id == user.id)
            .with_for_update(of=Alert)
        )
    ).one_or_none()
    if row is None:
        raise not_found()
    alert, recipient = row
    if alert.acknowledged_at is None:
        alert.acknowledged_at = datetime.now(UTC)
        alert.acknowledged_by = user.id
    out = _alert_out(alert, recipient, lang)
    await session.commit()
    return out


# --- индекс -------------------------------------------------------------------------------------------


def _domains(raw: dict | None) -> list[DomainOut]:
    raw = raw or {}
    return [
        DomainOut(key=key, z=float(raw[key]["z"]), label=raw[key]["label"])
        for key in DOMAINS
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


async def load_index(session: AsyncSession, recipient: CareRecipient, days: int, now: datetime) -> IndexOut:
    tz = ZoneInfo(recipient.timezone)
    today = now.astimezone(tz).date()
    since = today - timedelta(days=days - 1)
    rows = list(
        await session.scalars(
            select(IndexSnapshot)
            .options(
                load_only(
                    IndexSnapshot.day,
                    IndexSnapshot.value,
                    IndexSnapshot.baseline_ready,
                    IndexSnapshot.domains,
                )
            )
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
            ClockTest.created_at < datetime.combine(today + timedelta(days=1), time.min, tz),
        )
        .order_by(ClockTest.created_at, ClockTest.id)
    )
    calculated = recipient.support_level != "supervised"
    reset_day = recipient.baseline_reset_at.astimezone(tz).date() if recipient.baseline_reset_at else None
    latest = rows[-1] if calculated and rows else None
    if latest is not None and reset_day is not None and latest.day < reset_day:
        latest = None
    trend = None
    if latest is not None and latest.value is not None:
        trend_day = latest.day - timedelta(days=TREND_DAYS)
        if reset_day is None or trend_day >= reset_day:
            earlier = next((r.value for r in rows if r.day == trend_day), None)
            if trend_day < since:
                earlier = await session.scalar(
                    select(IndexSnapshot.value).where(
                        IndexSnapshot.recipient_id == recipient.id, IndexSnapshot.day == trend_day
                    )
                )
            if earlier is not None:
                trend = round(latest.value - earlier, 1)
    ready = bool(latest and latest.baseline_ready)
    remaining = None
    if calculated:
        remaining = 0 if ready else await sessions_to_baseline(session, recipient, today)
    return IndexOut(
        calculated=calculated,
        baseline_ready=ready,
        sessions_to_baseline=remaining,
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
    rid: uuid.UUID,
    member: Member,
    session: Session,
    days: Annotated[int, Query(ge=1, le=365)] = DEFAULT_INDEX_DAYS,
) -> IndexOut:
    recipient = await _recipient(session, rid)
    return await load_index(session, recipient, days, datetime.now(UTC))


# --- тесты часов и игры -------------------------------------------------------------------------------


@router.get("/recipients/{rid}/clock-tests", response_model=list[ClockTestListItem])
async def list_clock_tests(rid: uuid.UUID, member: Member, session: Session) -> list[ClockTestListItem]:
    """Список без `raw` — он нужен только на странице теста."""
    recipient = await _recipient(session, rid)
    rows = (
        await session.execute(
            select(
                ClockTest.id,
                ClockTest.created_at,
                ClockTest.total,
                ClockTest.contour,
                ClockTest.numbers,
                ClockTest.hands,
                ClockTest.level,
                ClockTest.thumbnail,
                _LEGACY_DRAWING,
                ElderSession,
            )
            .outerjoin(
                ElderSession,
                and_(ElderSession.id == ClockTest.session_id, ElderSession.recipient_id == rid),
            )
            .where(ClockTest.recipient_id == rid)
            .order_by(ClockTest.created_at.desc(), ClockTest.id.desc())
        )
    ).all()
    return [
        ClockTestListItem(
            id=r.id,
            created_at=r.created_at,
            total=r.total,
            contour=r.contour,
            numbers=r.numbers,
            hands=r.hands,
            level=_level(r.level, recipient),
            thumbnail=await _thumbnail(r.thumbnail, r.legacy_drawing),
            context=_context(r.ElderSession),
        )
        for r in rows
    ]


@router.get("/clock-tests/{test_id}", response_model=ClockTestDetail)
async def get_clock_test(
    test_id: uuid.UUID, user: CurrentUser, session: Session, lang: Lang = "ru"
) -> ClockTestDetail:
    result = (
        await session.execute(
            select(ClockTest, CareRecipient, ElderSession)
            .join(CareRecipient, CareRecipient.id == ClockTest.recipient_id)
            .join(CareCircleMember, CareCircleMember.recipient_id == ClockTest.recipient_id)
            .outerjoin(
                ElderSession,
                and_(
                    ElderSession.id == ClockTest.session_id,
                    ElderSession.recipient_id == ClockTest.recipient_id,
                ),
            )
            .where(ClockTest.id == test_id, CareCircleMember.user_id == user.id)
        )
    ).one_or_none()
    if result is None:
        raise not_found()
    row, recipient, context = result
    level = _level(row.level, recipient)
    if level is None:
        text, note = level_text("education_low", lang), None
    else:
        text = level_text(level, lang)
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
    return ClockTestDetail(
        id=row.id,
        created_at=row.created_at,
        total=row.total,
        contour=SubScore(score=row.contour, max=2),
        numbers=SubScore(score=row.numbers, max=4),
        hands=SubScore(score=row.hands, max=4),
        level=level,
        level_text=text,
        education_note=note,
        findings=findings,
        process=ProcessOut(**row.process),
        detected=Detected.model_validate(row.detected),
        model_version=row.model_version,
        raw=row.raw,
        context=_context(context),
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
    today = datetime.now(ZoneInfo(recipient.timezone)).date()
    since = today - timedelta(days=days - 1)
    query = (
        select(GameResult, ElderSession)
        .outerjoin(
            ElderSession, and_(ElderSession.id == GameResult.session_id, ElderSession.recipient_id == rid)
        )
        .where(GameResult.recipient_id == rid, GameResult.local_day.between(since, today))
    )
    if game is not None:
        query = query.where(GameResult.game == game)
    rows = await session.execute(query.order_by(GameResult.started_at.desc(), GameResult.id.desc()))
    return [
        GameOut(
            id=r.id,
            game=r.game,
            local_day=r.local_day,
            started_at=r.started_at,
            finished_at=r.finished_at,
            counts_for_index=r.counts_for_index,
            metrics=r.metrics,
            context=_context(context),
        )
        for r, context in rows.tuples()
    ]


# --- просьба пройти проверку ----------------------------------------------------------------------------


@router.post("/recipients/{rid}/request-test", response_model=TestRequestedOut)
async def request_test(rid: uuid.UUID, member: Member, session: Session) -> TestRequestedOut:
    """«Попросить пройти тест»: на телефоне появится баннер проверки (ТЗ 8.5, `test_due`)."""
    recipient = await session.get(CareRecipient, rid, with_for_update={"key_share": True})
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


async def load_medication(session: AsyncSession, recipient: CareRecipient, now: datetime) -> MedicationOut:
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

    last_week = ReminderEvent.scheduled_for >= now - timedelta(days=7)
    confirmed, total, confirmed_week, total_week = (
        await session.execute(
            select(
                func.count().filter(ReminderEvent.status == "confirmed"),
                func.count(),
                func.count().filter(last_week, ReminderEvent.status == "confirmed"),
                func.count().filter(last_week),
            )
            .join(Reminder, Reminder.id == ReminderEvent.reminder_id)
            .where(
                ReminderEvent.recipient_id == recipient.id,
                Reminder.kind == "medication",
                ReminderEvent.status.in_(("confirmed", "missed")),
                ReminderEvent.scheduled_for.between(now - timedelta(days=30), now),
            )
        )
    ).one()

    return MedicationOut(
        today=[
            MedicationEventOut(id=i, title=title, scheduled_for=at, status=status)
            for i, title, at, status in today.tuples()
        ],
        adherence_7d=_percent(confirmed_week, total_week),
        adherence_30d=_percent(confirmed, total),
    )


async def _observations(
    session: AsyncSession, recipient: CareRecipient, now: datetime
) -> ObservationsSummaryOut:
    last = await session.scalar(
        select(Questionnaire)
        .options(
            load_only(Questionnaire.created_at, Questionnaire.score, Questionnaire.valid, Questionnaire.flags)
        )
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
    active_devices_query = (
        select(func.count()).where(Device.recipient_id == rid, Device.revoked_at.is_(None))
    ).scalar_subquery()
    row = (
        await session.execute(select(CareRecipient, active_devices_query).where(CareRecipient.id == rid))
    ).one_or_none()
    if row is None:
        raise not_found()
    recipient, active_devices = row
    now = datetime.now(UTC)
    unread_ids = select(Alert.id).where(
        Alert.recipient_id == rid, Alert.acknowledged_at.is_(None), Alert.severity.in_(UNREAD_SEVERITIES)
    )
    recent_ids = (
        select(Alert.id)
        .where(Alert.recipient_id == rid)
        .order_by(Alert.created_at.desc(), Alert.id.desc())
        .limit(RECENT_ALERTS)
    )
    alerts = list(
        await session.scalars(
            select(Alert)
            .where(Alert.id.in_(union_all(unread_ids, recent_ids)))
            .order_by(Alert.created_at.desc(), Alert.id.desc())
        )
    )
    last_clock = (
        await session.execute(
            select(
                ClockTest.id,
                ClockTest.created_at,
                ClockTest.total,
                ClockTest.level,
                ClockTest.thumbnail,
                _LEGACY_DRAWING,
            )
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
        unread_alerts=[
            _alert_out(a, recipient, lang)
            for a in alerts
            if a.acknowledged_at is None and a.severity in UNREAD_SEVERITIES
        ],
        index=await load_index(session, recipient, DEFAULT_INDEX_DAYS, now),
        medication=await load_medication(session, recipient, now),
        last_clock_test=LastClockOut(
            id=last_clock.id,
            created_at=last_clock.created_at,
            total=last_clock.total,
            level=_level(last_clock.level, recipient),
            thumbnail=await _thumbnail(last_clock.thumbnail, last_clock.legacy_drawing),
        )
        if last_clock is not None
        else None,
        next_check_in_days=await next_check_in_days(session, recipient, now),
        test_requested_at=recipient.test_requested_at,
        observations=await _observations(session, recipient, now),
        recent_alerts=[_alert_out(a, recipient, lang) for a in alerts[:RECENT_ALERTS]],
    )
