"""R4 — острое ухудшение (ТЗ 8.24.4): тревога, окно исключения сессий и досрочное закрытие окна.

Окно `[дата R4 − 2 дня; дата R4 + 14 дней]`: прошедшие сессии исключаются сразу, будущие — при создании
(по `care_recipients.acute_window_until`, `decide_session`). Дата R4 — местный день события из дневника.
R4 по данным (P1) — не в MVP.
"""

from __future__ import annotations

from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Alert, CareRecipient, ClockTest, ElderSession, GameResult, IndexSnapshot
from app.services.sessions import local_day, refresh_index
from app.services.signals import ACUTE_DAYS_AFTER, ACUTE_DAYS_BEFORE, is_urgent
from app.services.telegram import Outgoing


async def _refresh_excluded(
    session: AsyncSession, recipient: CareRecipient, changed: list[ElderSession], now: datetime
) -> None:
    ids = [row.id for row in changed]
    days = {local_day(row.started_at, recipient.timezone) for row in changed}
    games = await session.scalar(select(func.min(GameResult.local_day)).where(GameResult.session_id.in_(ids)))
    clocks = await session.scalar(select(func.min(ClockTest.created_at)).where(ClockTest.session_id.in_(ids)))
    if games is not None:
        days.add(games)
    if clocks is not None:
        days.add(local_day(clocks, recipient.timezone))
    first_day = min(days)
    if recipient.baseline_reset_at is not None:
        reset_day = local_day(recipient.baseline_reset_at, recipient.timezone)
        first_day = max(first_day, reset_day)
        days = {day for day in days if day >= reset_day}
    # Последующие снимки могли использовать исключённые результаты или построенную на них норму.
    days.update(
        await session.scalars(
            select(IndexSnapshot.day).where(
                IndexSnapshot.recipient_id == recipient.id,
                IndexSnapshot.day.between(first_day, local_day(now, recipient.timezone)),
            )
        )
    )
    await refresh_index(session, recipient, days, now)


def active_window_until(window_until: date | None, today: date) -> date | None:
    return window_until if window_until is not None and window_until >= today else None


async def trigger_r4(
    session: AsyncSession, recipient: CareRecipient, *, occurred_at: datetime, payload: dict, now: datetime
) -> Outgoing | None:
    """Тревога `acute_change` и окно острого состояния (QUESTION-11).

    Сообщение кругу отправляет вызывающий — после коммита.
    """
    tz = ZoneInfo(recipient.timezone)
    day = local_day(occurred_at, recipient.timezone)
    start, end = day - timedelta(days=ACUTE_DAYS_BEFORE), day + timedelta(days=ACUTE_DAYS_AFTER)
    today = local_day(now, recipient.timezone)
    if end >= today and (recipient.acute_window_until is None or recipient.acute_window_until < end):
        recipient.acute_window_until = end

    # Прошедшие сессии окна: результаты, полученные в остром состоянии, неточны (ТЗ 8.24.4).
    since = datetime.combine(start, time.min, tzinfo=tz)
    until = datetime.combine(end + timedelta(days=1), time.min, tzinfo=tz)
    rows = await session.scalars(
        select(ElderSession)
        .where(
            ElderSession.recipient_id == recipient.id,
            ElderSession.started_at >= since,
            ElderSession.started_at < until,
            ElderSession.started_at <= now,
        )
        .with_for_update()
    )
    changed = []
    for row in rows:
        # Причина `acute` важнее `unwell` и ручной (как при создании сессии); «Плохо» остаётся в context.
        if not row.excluded_from_index:
            changed.append(row)
        row.excluded_from_index = True
        row.excluded_reason = "acute"
    if changed:
        await _refresh_excluded(session, recipient, changed, now)

    stale = not is_urgent(occurred_at, now)
    payload = {
        **payload,
        "occurred_at": occurred_at.astimezone(UTC).isoformat(),
        "window": [start.isoformat(), end.isoformat()],
    }
    if stale:
        payload["stale"] = True
    alert = Alert(
        recipient_id=recipient.id,
        kind="acute_change",
        severity="warning" if stale else "critical",
        payload=payload,
        created_at=now,
    )
    session.add(alert)
    await session.flush()
    return None if stale else Outgoing(recipient.id, "acute_change", {}, alert.id)


async def resolve_acute(session: AsyncSession, recipient: CareRecipient, now: datetime) -> None:
    """«Состояние вернулось к обычному»: будущие сессии снова идут в норму, уровень «Срочно» снимается.

    Уже исключённые сессии окна остаются исключёнными — они прошли во время острого состояния.
    """
    recipient.acute_window_until = None
    stamp = func.jsonb_build_object("resolved_at", now.astimezone(UTC).isoformat())
    await session.execute(
        update(Alert)
        .where(
            Alert.recipient_id == recipient.id,
            Alert.kind == "acute_change",
            Alert.payload["resolved_at"].astext.is_(None),
        )
        .values(payload=Alert.payload.op("||")(stamp.cast(JSONB)))
    )
