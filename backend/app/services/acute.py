"""R4 — острое ухудшение (ТЗ 8.24.4): тревога, окно исключения сессий и досрочное закрытие окна.

Окно `[дата R4 − 2 дня; дата R4 + 14 дней]`: прошедшие сессии исключаются сразу, будущие — при создании
(по `care_recipients.acute_window_until`, `decide_session`). Дата R4 — местный день события из дневника.
R4 по данным (P1) — не в MVP.
"""

from __future__ import annotations

from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Alert, CareRecipient, ElderSession
from app.services.sessions import local_day, refresh_index
from app.services.telegram import Outgoing

ACUTE_DAYS_BEFORE = 2
ACUTE_DAYS_AFTER = 14


async def trigger_r4(
    session: AsyncSession, recipient: CareRecipient, *, occurred_at: datetime, payload: dict, now: datetime
) -> Outgoing:
    """Тревога `acute_change` (critical) и окно острого состояния.

    Сообщение кругу отправляет вызывающий — после коммита.
    """
    tz = ZoneInfo(recipient.timezone)
    day = local_day(occurred_at, recipient.timezone)
    start, end = day - timedelta(days=ACUTE_DAYS_BEFORE), day + timedelta(days=ACUTE_DAYS_AFTER)
    if recipient.acute_window_until is None or recipient.acute_window_until < end:
        recipient.acute_window_until = end

    # Прошедшие сессии окна: результаты, полученные в остром состоянии, неточны (ТЗ 8.24.4).
    since = datetime.combine(start, time.min, tzinfo=tz)
    until = min(datetime.combine(end + timedelta(days=1), time.min, tzinfo=tz), now)
    rows = await session.scalars(
        select(ElderSession)
        .where(
            ElderSession.recipient_id == recipient.id,
            ElderSession.started_at >= since,
            ElderSession.started_at < until,
        )
        .with_for_update()
    )
    days = set()
    for row in rows:
        # Причина `acute` важнее `unwell` и ручной (как при создании сессии); «Плохо» остаётся в context.
        if not row.excluded_from_index:
            days.add(local_day(row.started_at, recipient.timezone))
        row.excluded_from_index = True
        row.excluded_reason = "acute"
    if days:
        await refresh_index(session, recipient, days, now)

    alert = Alert(
        recipient_id=recipient.id,
        kind="acute_change",
        severity="critical",
        payload={**payload, "window": [start.isoformat(), end.isoformat()]},
        created_at=now,
    )
    session.add(alert)
    await session.flush()
    return Outgoing(recipient.id, "acute_change", {}, alert.id)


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
