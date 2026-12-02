"""Напоминания (ТЗ 8.7): плановое время событий, перегенерация будущих `pending`, соблюдение режима.

Текущее время передаётся аргументом `now`.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Alert, CareRecipient, Reminder, ReminderEvent
from app.schemas.reminders import ReminderKind
from app.services.telegram import Outgoing

HORIZON_DAYS = 2  # события на сегодня и завтра в поясе подопечного (ТЗ 8.7.3, шаг 1)
ADHERENCE_STATUSES = ("confirmed", "missed")


CONFIRM_AHEAD = timedelta(hours=1)
CLIENT_TS_MAX_AGE = timedelta(days=2)


def local_day_bounds(now: datetime, tz: ZoneInfo) -> tuple[datetime, datetime]:
    start = datetime.combine(now.astimezone(tz).date(), time.min, tz)
    return start, start + timedelta(days=1)


def confirmation_time(scheduled_for: datetime, now: datetime, client_ts: datetime | None) -> datetime:
    """Принимаем правдоподобный момент действия из очереди, иначе фиксируем приём сервером."""
    earliest = max(now - CLIENT_TS_MAX_AGE, scheduled_for - CONFIRM_AHEAD)
    return client_ts if client_ts is not None and earliest <= client_ts <= now else now


def mark_missed(event: ReminderEvent, title: str, timezone: str, now: datetime) -> tuple[Alert, Outgoing]:
    event.status = "missed"
    event.escalated_at = now
    at = event.scheduled_for.astimezone(ZoneInfo(timezone)).strftime("%H:%M")
    alert = Alert(
        id=uuid.uuid4(),
        recipient_id=event.recipient_id,
        kind="missed_reminder",
        severity="warning",
        created_at=now,
        payload={
            "reminder_event_id": str(event.id),
            "reminder_id": str(event.reminder_id),
            "title": title,
            "time": at,
        },
    )
    message = Outgoing(event.recipient_id, "missed_reminder", {"title": title, "time": at}, alert.id)
    return alert, message


def planned_times(
    times: list[str], days_of_week: list[int], timezone: str, now: datetime, horizon_days: int = HORIZON_DAYS
) -> list[datetime]:
    """Моменты событий на сегодня и завтра (местные дни, ISO-дни недели), без уже прошедших (ТЗ 8.7.3)."""
    tz = ZoneInfo(timezone)
    today = now.astimezone(tz).date()
    now_utc = now.astimezone(UTC)
    moments: set[datetime] = set()
    for offset in range(horizon_days):
        day = today + timedelta(days=offset)
        if day.isoweekday() not in days_of_week:
            continue
        for hhmm in times:
            moment = datetime.combine(day, time.fromisoformat(hhmm), tzinfo=tz)
            # Пропускаем отсутствующее местное время при переводе часов. При повторе
            # берём первое вхождение (fold=0), чтобы событие было одно.
            utc = moment.astimezone(UTC)
            if utc >= now_utc and utc.astimezone(tz).replace(tzinfo=None) == moment.replace(tzinfo=None):
                moments.add(moment)
    return sorted(moments)


async def lock_recipient_for_reminders(session: AsyncSession, recipient_id: uuid.UUID) -> str | None:
    """Защита от параллельного удаления подопечного. Блокировка берётся до напоминания."""
    return await session.scalar(
        select(CareRecipient.timezone)
        .where(CareRecipient.id == recipient_id)
        .with_for_update(read=True, key_share=True)
    )


async def ensure_events(session: AsyncSession, reminder: Reminder, now: datetime) -> None:
    """Создать недостающие события из расписания, актуального после захвата блокировки."""
    locked_timezone = await lock_recipient_for_reminders(session, reminder.recipient_id)
    if locked_timezone is None:
        return
    current = await session.scalar(
        select(Reminder)
        .where(Reminder.id == reminder.id)
        .with_for_update(key_share=True)
        .execution_options(populate_existing=True)
    )
    if current is not None:
        await _insert_events(session, current, locked_timezone, now)


async def _insert_events(session: AsyncSession, reminder: Reminder, timezone: str, now: datetime) -> None:
    if not reminder.active:
        return
    moments = planned_times(reminder.times, reminder.days_of_week, timezone, now)
    if not moments:
        return
    await session.execute(
        insert(ReminderEvent)
        .values(
            [
                {
                    "id": uuid.uuid4(),
                    "reminder_id": reminder.id,
                    "recipient_id": reminder.recipient_id,
                    "scheduled_for": m,
                }
                for m in moments
            ]
        )
        .on_conflict_do_nothing(index_elements=["reminder_id", "scheduled_for"])
    )


async def regenerate_events(session: AsyncSession, reminder: Reminder, timezone: str, now: datetime) -> None:
    """Пересоздать будущие `pending` (ТЗ 8.7.1). Вызывающий держит блокировки подопечного и напоминания."""
    await session.execute(
        delete(ReminderEvent).where(
            ReminderEvent.reminder_id == reminder.id,
            ReminderEvent.status == "pending",
            ReminderEvent.scheduled_for >= now,
        )
    )
    await _insert_events(session, reminder, timezone, now)


def _percent(part: int, total: int) -> int | None:
    return round(100 * part / total) if total else None


async def adherence(
    session: AsyncSession, recipient_id: uuid.UUID, now: datetime, *, kind: ReminderKind | None = None
) -> tuple[int | None, int | None]:
    """Соблюдение режима за 7 и 30 дней (ТЗ 8.7.5).

    confirmed / (confirmed + missed), только напоминания с подтверждением.
    """
    week = ReminderEvent.scheduled_for >= now - timedelta(days=7)
    confirmed = ReminderEvent.status == "confirmed"
    query = (
        select(
            func.count().filter(week, confirmed),
            func.count().filter(week),
            func.count().filter(confirmed),
            func.count(),
        )
        .join(Reminder, Reminder.id == ReminderEvent.reminder_id)
        .where(
            ReminderEvent.recipient_id == recipient_id,
            Reminder.requires_confirmation.is_(True),
            ReminderEvent.status.in_(ADHERENCE_STATUSES),
            ReminderEvent.scheduled_for.between(now - timedelta(days=30), now),
        )
    )
    if kind is not None:
        query = query.where(Reminder.kind == kind)
    row = (await session.execute(query)).one()
    return _percent(row[0], row[1]), _percent(row[2], row[3])
