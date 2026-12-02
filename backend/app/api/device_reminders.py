"""Телефон пожилого — напоминания (ТЗ 8.7.4, 10.6): события на сегодня, отметка, «Позже»."""

from __future__ import annotations

import logging
import uuid
from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Request, Response
from pydantic import AwareDatetime, BaseModel, Field
from sqlalchemy import select

from app.api.deps import CurrentDevice, Session, utcnow
from app.errors import AppError, ErrorResponse, not_found
from app.models import CareRecipient, Reminder, ReminderEvent
from app.schemas.reminders import EventStatus, ReminderKind

logger = logging.getLogger(__name__)
router = APIRouter(
    prefix="/device",
    tags=["device"],
    responses={401: {"model": ErrorResponse, "description": "Нет или неверный X-Device-Token"}},
)

CONFIRM_AHEAD = timedelta(hours=1)  # как у семьи: заранее отмечается только ближайшее событие
SNOOZE_MIN, SNOOZE_MAX = 5, 30  # «Позже (10 мин)», ТЗ 8.7.4
CLIENT_TS_MAX_AGE = timedelta(days=2)  # отметка из outbox старше — время сервера
NO_STORE = {"Cache-Control": "no-store"}


class DeviceReminderEventOut(BaseModel):
    id: uuid.UUID
    kind: ReminderKind
    title: str
    dose_note: str | None
    scheduled_for: datetime
    status: EventStatus
    snoozed_until: datetime | None
    confirmed_at: datetime | None
    requires_confirmation: bool
    photo_url: str | None = Field(description="Подписанная ссылка на фото (живёт ограниченное время)")
    voice_url: str | None = Field(description="Подписанная ссылка на голос семьи")


class DeviceTodayOut(BaseModel):
    server_time: datetime = Field(description="Время сервера — телефон сверяет с ним свои часы")
    events: list[DeviceReminderEventOut]


class ConfirmIn(BaseModel):
    client_ts: AwareDatetime | None = Field(default=None, description="Время нажатия на телефоне (outbox)")


class SnoozeIn(BaseModel):
    minutes: int = Field(default=10, ge=SNOOZE_MIN, le=SNOOZE_MAX)


def _out(event: ReminderEvent, reminder: Reminder, urls: dict[str, str]) -> DeviceReminderEventOut:
    return DeviceReminderEventOut(
        id=event.id,
        kind=reminder.kind,  # type: ignore[arg-type]
        title=reminder.title,
        dose_note=reminder.dose_note,
        scheduled_for=event.scheduled_for,
        status=event.status,  # type: ignore[arg-type]
        snoozed_until=event.snoozed_until,
        confirmed_at=event.confirmed_at,
        requires_confirmation=reminder.requires_confirmation,
        photo_url=urls.get(reminder.photo_path or ""),
        voice_url=urls.get(reminder.voice_note_path or ""),
    )


async def _signed(request: Request, reminders: list[Reminder]) -> dict[str, str]:
    paths = sorted({p for r in reminders for p in (r.photo_path, r.voice_note_path) if p})
    if not paths:
        return {}
    try:
        return await request.app.state.storage.signed_urls(paths)
    except Exception:  # без фото и голоса напоминание всё равно показывается
        logger.warning("REMINDER_MEDIA_URLS_FAILED")
        return {}


@router.get("/today", response_model=DeviceTodayOut)
async def today(
    device: CurrentDevice, session: Session, request: Request, response: Response
) -> DeviceTodayOut:
    """События напоминаний на сегодня по местному дню подопечного (ТЗ 10.6)."""
    tz = ZoneInfo(
        await session.scalar(select(CareRecipient.timezone).where(CareRecipient.id == device.recipient_id))
    )
    now = utcnow()
    start = datetime.combine(now.astimezone(tz).date(), time.min, tz)
    rows = (
        (
            await session.execute(
                select(ReminderEvent, Reminder)
                .join(Reminder, Reminder.id == ReminderEvent.reminder_id)
                .where(
                    ReminderEvent.recipient_id == device.recipient_id,
                    ReminderEvent.scheduled_for >= start,
                    ReminderEvent.scheduled_for < start + timedelta(days=1),
                )
                .order_by(ReminderEvent.scheduled_for, ReminderEvent.id)
            )
        )
        .tuples()
        .all()
    )
    await session.commit()
    urls = await _signed(request, [reminder for _, reminder in rows])
    response.headers.update(NO_STORE)
    return DeviceTodayOut(server_time=now, events=[_out(event, reminder, urls) for event, reminder in rows])


async def _locked_event(session: Session, device_recipient: uuid.UUID, event_id: uuid.UUID) -> tuple:
    row = (
        (
            await session.execute(
                select(ReminderEvent, Reminder)
                .join(Reminder, Reminder.id == ReminderEvent.reminder_id)
                .where(ReminderEvent.id == event_id, ReminderEvent.recipient_id == device_recipient)
                .with_for_update(of=ReminderEvent)
            )
        )
        .tuples()
        .one_or_none()
    )
    if row is None:
        raise not_found()
    return row


@router.post(
    "/reminder-events/{event_id}/confirm",
    response_model=DeviceReminderEventOut,
    responses={
        404: {"model": ErrorResponse},
        409: {"model": ErrorResponse, "description": "Событие ещё не наступило"},
    },
)
async def confirm(
    event_id: uuid.UUID, body: ConfirmIn, device: CurrentDevice, session: Session, request: Request
) -> DeviceReminderEventOut:
    """«Ичтим ✓» (ТЗ 8.7.4). Повтор ничего не меняет; отметка после эскалации — «с опозданием» у семьи."""
    event, reminder = await _locked_event(session, device.recipient_id, event_id)
    now = utcnow()
    if event.status != "confirmed":
        if event.scheduled_for > now + CONFIRM_AHEAD:
            raise AppError(409, "EVENT_NOT_DUE", "This reminder is not due yet")
        at = now
        if body.client_ts is not None and now - CLIENT_TS_MAX_AGE <= body.client_ts <= now:
            # Из outbox: время нажатия, а не доставки (ТЗ 10.6).
            at = max(body.client_ts, event.scheduled_for - CONFIRM_AHEAD)
        event.status = "confirmed"
        event.confirmed_at = at
        event.confirmed_by = "elder"
        event.snoozed_until = None
    await session.commit()
    return _out(event, reminder, await _signed(request, [reminder]))


@router.post(
    "/reminder-events/{event_id}/snooze",
    response_model=DeviceReminderEventOut,
    responses={
        404: {"model": ErrorResponse},
        409: {"model": ErrorResponse, "description": "Событие уже закрыто"},
    },
)
async def snooze(
    event_id: uuid.UUID, body: SnoozeIn, device: CurrentDevice, session: Session, request: Request
) -> DeviceReminderEventOut:
    """«Позже (10 мин)»: срок эскалации всё равно считается от `scheduled_for` (ТЗ 8.7.4)."""
    event, reminder = await _locked_event(session, device.recipient_id, event_id)
    if event.status not in ("pending", "notified"):
        raise AppError(409, "EVENT_CLOSED", "This reminder is already closed")
    event.snoozed_until = utcnow() + timedelta(minutes=body.minutes)
    await session.commit()
    return _out(event, reminder, await _signed(request, [reminder]))
