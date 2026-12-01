"""Планировщик (ТЗ 8.7.3): тик раз в минуту, идемпотентный, под `pg_try_advisory_lock(42)`.

Текущее время передаётся аргументом `now`. Каждый шаг коммитит свою работу; Telegram уходит после коммитов.
Web Push (шаг 2) — P1, задача 4.7: пока событие только помечается `notified`.
"""

from __future__ import annotations

import asyncio
import logging
import time as clock
import uuid
from collections.abc import Callable
from dataclasses import asdict, dataclass, field
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import delete, exists, func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.models import (
    Alert,
    CareRecipient,
    Device,
    LocationPing,
    PairingCode,
    Questionnaire,
    Reminder,
    ReminderEvent,
    TelegramLinkToken,
)
from app.services.index.store import recompute_day, run_rules
from app.services.reminders import planned_times
from app.services.signal_store import refresh_signals
from app.services.telegram import Outgoing, TelegramSender, deliver

logger = logging.getLogger(__name__)

LOCK_ID = 42
NOTIFY_WINDOW = timedelta(hours=2)  # старше — уже не напоминаем
SKIP_AFTER = timedelta(hours=2)  # без подтверждения: через 2 ч просто `skipped`
MORNING = time(5, 0)  # утренняя отметка считается с 05:00 (ТЗ 8.19)
DAILY_JOB_AT = time(20, 0)  # ежедневные задачи в 20:00 местного (ТЗ 8.7.3, шаг 5)
IQCODE_EVERY_DAYS = 90
IQCODE_REMIND_EVERY_DAYS = 7
PINGS_KEEP = timedelta(days=7)


@dataclass
class TickStats:
    locked: bool = True
    events_created: int = 0
    notified: int = 0
    renotified: int = 0
    missed: int = 0
    skipped: int = 0
    checkin_alerts: int = 0
    daily_jobs: int = 0
    rule_alerts: int = 0
    iqcode_reminders: int = 0
    cleaned: int = 0
    telegram_sent: int = 0
    duration_ms: int = 0
    messages: list[Outgoing] = field(default_factory=list, repr=False)

    def public(self) -> dict[str, int | bool]:
        data = asdict(self)
        data.pop("messages")
        return data


# --- чистые правила --------------------------------------------------------------------------------


def morning_of(local_now: datetime) -> datetime:
    return datetime.combine(local_now.date(), MORNING, tzinfo=local_now.tzinfo)


def checkin_due(
    local_now: datetime,
    deadline: time,
    last_checkin_at: datetime | None,
    last_seen_at: datetime | None,
    alerted_on: date | None,
) -> bool:
    """Нет отметки и активности приложения с 05:00 к сроку, тревоги сегодня ещё не было (ТЗ 8.19)."""
    morning = morning_of(local_now)
    deadline_at = datetime.combine(local_now.date(), max(deadline, MORNING), tzinfo=local_now.tzinfo)
    if local_now < deadline_at or alerted_on == local_now.date():
        return False
    checked_in = last_checkin_at is not None and last_checkin_at >= morning
    active = last_seen_at is not None and last_seen_at >= morning
    return not checked_in and not active


def daily_job_due(local_now: datetime, last_daily_job_on: date | None) -> bool:
    return local_now.time() >= DAILY_JOB_AT and last_daily_job_on != local_now.date()


def iqcode_reminder_due(today: date, last_filled: date, reminded_on: date | None) -> bool:
    """Опросник не заполнялся ≥ 90 дней, напоминание — не чаще раза в 7 дней (ТЗ 8.7.3, шаг 5)."""
    if (today - last_filled).days < IQCODE_EVERY_DAYS:
        return False
    return reminded_on is None or (today - reminded_on).days >= IQCODE_REMIND_EVERY_DAYS


# --- шаги ------------------------------------------------------------------------------------------


async def create_events(session: AsyncSession, now: datetime, stats: TickStats) -> None:
    """Шаг 1: события на сегодня и завтра в поясе подопечного, без уже прошедшего времени."""
    rows = await session.execute(
        select(
            Reminder.id, Reminder.recipient_id, Reminder.times, Reminder.days_of_week, CareRecipient.timezone
        )
        .join(CareRecipient, CareRecipient.id == Reminder.recipient_id)
        .where(Reminder.active.is_(True))
    )
    values = [
        {"id": uuid.uuid4(), "reminder_id": rid, "recipient_id": recipient_id, "scheduled_for": moment}
        for rid, recipient_id, times, days, tz in rows.tuples()
        for moment in planned_times(times, days, tz, now)
    ]
    if values:
        created = await session.execute(
            insert(ReminderEvent)
            .values(values)
            .on_conflict_do_nothing(index_elements=["reminder_id", "scheduled_for"])
            .returning(ReminderEvent.id)
        )
        stats.events_created = len(created.all())
    await session.commit()


async def notify_due(session: AsyncSession, now: datetime, stats: TickStats) -> None:
    """Шаг 2: наступившие `pending` → `notified`; отложенные с истёкшим `snoozed_until` — повтор."""
    notified = await session.execute(
        update(ReminderEvent)
        .where(
            ReminderEvent.status == "pending",
            ReminderEvent.scheduled_for <= now,
            ReminderEvent.scheduled_for >= now - NOTIFY_WINDOW,
        )
        .values(status="notified", notified_at=now)
        .returning(ReminderEvent.id)
    )
    stats.notified = len(notified.all())
    renotified = await session.execute(
        update(ReminderEvent)
        .where(ReminderEvent.status == "notified", ReminderEvent.snoozed_until <= now)
        .values(snoozed_until=None)
        .returning(ReminderEvent.id)
    )
    stats.renotified = len(renotified.all())
    # TODO(4.7): Web Push на устройства подопечного для notified и renotified.
    await session.commit()


async def escalate(session: AsyncSession, now: datetime, stats: TickStats) -> None:
    """Шаг 3: не отмечено за N минут → `missed`, тревога и Telegram ровно один раз.

    Напоминания без подтверждения через 2 ч просто становятся `skipped`.
    """
    overdue = (
        ReminderEvent.scheduled_for + func.make_interval(0, 0, 0, 0, 0, Reminder.escalate_after_min) <= now
    )
    rows = await session.execute(
        select(ReminderEvent, Reminder.title, CareRecipient.timezone)
        .join(Reminder, Reminder.id == ReminderEvent.reminder_id)
        .join(CareRecipient, CareRecipient.id == ReminderEvent.recipient_id)
        .where(
            ReminderEvent.status.in_(("pending", "notified")),
            ReminderEvent.escalated_at.is_(None),
            Reminder.requires_confirmation.is_(True),
            overdue,
        )
        .with_for_update(of=ReminderEvent, skip_locked=True)
    )
    for event, title, tz in rows.tuples():
        event.status = "missed"
        event.escalated_at = now
        at = event.scheduled_for.astimezone(ZoneInfo(tz)).strftime("%H:%M")
        alert = Alert(
            recipient_id=event.recipient_id,
            kind="missed_reminder",
            severity="warning",
            payload={
                "reminder_event_id": str(event.id),
                "reminder_id": str(event.reminder_id),
                "title": title,
                "time": at,
            },
        )
        session.add(alert)
        await session.flush()
        stats.messages.append(
            Outgoing(event.recipient_id, "missed_reminder", {"title": title, "time": at}, alert.id)
        )
        stats.missed += 1
    skipped = await session.execute(
        update(ReminderEvent)
        .where(
            ReminderEvent.reminder_id == Reminder.id,
            Reminder.requires_confirmation.is_(False),
            ReminderEvent.status.in_(("pending", "notified")),
            ReminderEvent.scheduled_for <= now - SKIP_AFTER,
        )
        .values(status="skipped")
        .returning(ReminderEvent.id)
    )
    stats.skipped = len(skipped.all())
    await session.commit()


async def check_morning(session: AsyncSession, now: datetime, stats: TickStats) -> None:
    """Шаг 4: утренняя отметка (ТЗ 8.19). Только для подопечных с привязанным телефоном."""
    has_device = exists().where(Device.recipient_id == CareRecipient.id, Device.revoked_at.is_(None))
    recipients = await session.scalars(
        select(CareRecipient)
        .where(CareRecipient.checkin_enabled.is_(True), has_device)
        .with_for_update(skip_locked=True)
    )
    for r in recipients:
        local_now = now.astimezone(ZoneInfo(r.timezone))
        if not checkin_due(
            local_now, r.checkin_deadline, r.last_checkin_at, r.last_seen_at, r.checkin_alerted_on
        ):
            continue
        r.checkin_alerted_on = local_now.date()
        alert = Alert(
            recipient_id=r.id,
            kind="checkin_missed",
            severity="warning",
            payload={"day": local_now.date().isoformat()},
        )
        session.add(alert)
        await session.flush()
        stats.messages.append(Outgoing(r.id, "checkin_missed", {}, alert.id))
        stats.checkin_alerts += 1
    await session.commit()


def _rule_message(alert: Alert) -> Outgoing:
    if alert.kind == "clock_drop":
        return Outgoing(
            alert.recipient_id, "clock_drop", {"total": alert.payload.get("total", "—")}, alert.id
        )
    template = "decline_orientation" if alert.payload.get("topic") == "orientation" else "decline"
    return Outgoing(alert.recipient_id, template, {}, alert.id)


async def daily_jobs(session: AsyncSession, now: datetime, stats: TickStats) -> None:
    """Шаг 5: в 20:00 местного один раз в день.

    Снимок индекса, правила 8.6.6, сигналы 8.24, напоминание об опроснике.
    """
    candidates = await session.execute(
        select(CareRecipient.id, CareRecipient.timezone, CareRecipient.last_daily_job_on)
    )
    due = [rid for rid, tz, last in candidates.tuples() if daily_job_due(now.astimezone(ZoneInfo(tz)), last)]
    await session.commit()
    for rid in due:
        try:
            await _daily_job(session, rid, now, stats)
        except Exception:  # сбой одного подопечного не должен останавливать остальных
            await session.rollback()
            logger.exception("DAILY_JOB_FAILED recipient=%s", rid)


async def _daily_job(session: AsyncSession, rid: uuid.UUID, now: datetime, stats: TickStats) -> None:
    recipient = await session.get(CareRecipient, rid, with_for_update=True, populate_existing=True)
    if recipient is None:
        return
    local_now = now.astimezone(ZoneInfo(recipient.timezone))
    today = local_now.date()
    if not daily_job_due(local_now, recipient.last_daily_job_on):
        return  # уже сделал параллельный запуск
    # В «Под присмотром» тесты и индекс отключены (ТЗ 8.16.2).
    if recipient.support_level != "supervised":
        await recompute_day(session, rid, today)
        for alert in await run_rules(session, rid, today):
            stats.messages.append(_rule_message(alert))
            stats.rule_alerts += 1
    stats.messages.extend(await refresh_signals(session, rid, now))
    last_iqcode = await session.scalar(
        select(func.max(Questionnaire.created_at)).where(
            Questionnaire.recipient_id == rid, Questionnaire.kind == "iqcode16", Questionnaire.valid.is_(True)
        )
    )
    tz = ZoneInfo(recipient.timezone)
    last_filled = (last_iqcode or recipient.created_at).astimezone(tz).date()
    if iqcode_reminder_due(today, last_filled, recipient.iqcode_reminded_on):
        recipient.iqcode_reminded_on = today
        stats.messages.append(Outgoing(rid, "iqcode_due"))
        stats.iqcode_reminders += 1
    recipient.last_daily_job_on = today
    await session.commit()
    stats.daily_jobs += 1


async def cleanup(session: AsyncSession, now: datetime, stats: TickStats) -> None:
    """Шаг 6: точки геолокации старше 7 дней, просроченные коды привязки и токены Telegram."""
    for statement in (
        delete(LocationPing).where(LocationPing.created_at < now - PINGS_KEEP),
        delete(PairingCode).where(PairingCode.expires_at < now),
        delete(TelegramLinkToken).where(TelegramLinkToken.expires_at < now),
    ):
        result = await session.execute(statement)
        stats.cleaned += result.rowcount or 0  # type: ignore[attr-defined]
    await session.commit()


# --- тик -------------------------------------------------------------------------------------------


async def tick(
    engine: AsyncEngine,
    sessionmaker: async_sessionmaker[AsyncSession],
    sender: TelegramSender,
    now: datetime,
) -> TickStats:
    """Один тик. Блокировка держится на отдельном соединении — пул не отдаст его другому запросу."""
    started = clock.perf_counter()
    stats = TickStats()
    async with engine.connect() as lock_conn:
        got = await lock_conn.scalar(select(func.pg_try_advisory_lock(LOCK_ID)))
        await lock_conn.commit()
        if not got:
            stats.locked = False
            return stats
        try:
            async with sessionmaker() as session:
                for step in (create_events, notify_due, escalate, check_morning, daily_jobs, cleanup):
                    await step(session, now, stats)
                stats.telegram_sent = await deliver(session, sender, stats.messages)
        finally:
            await lock_conn.scalar(select(func.pg_advisory_unlock(LOCK_ID)))
            await lock_conn.commit()
    stats.duration_ms = round((clock.perf_counter() - started) * 1000)
    logger.info("TICK %s", stats.public())
    return stats


INTERNAL_INTERVAL_S = 60


async def run_periodically(
    engine: AsyncEngine,
    sessionmaker: async_sessionmaker[AsyncSession],
    sender: Callable[[], TelegramSender],
    interval_s: float = INTERNAL_INTERVAL_S,
) -> None:
    """Локально (`ENABLE_INTERNAL_SCHEDULER=true`): та же функция тика раз в минуту в фоне `lifespan`."""
    while True:
        try:
            await tick(engine, sessionmaker, sender(), datetime.now(UTC))
        except Exception:  # следующий тик — через минуту, приложение продолжает работать
            logger.exception("INTERNAL_TICK_FAILED")
        await asyncio.sleep(interval_s)
