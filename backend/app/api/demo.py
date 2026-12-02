"""Демо-кнопки для питча (ТЗ 5.2 «демо-панель», 10.1): только при `DEMO_MODE=true`, иначе 404.

Авторизация: токен устройства (подопечный — из токена) или JWT участника круга + `recipient_id` (ТЗ 10.1).
"""

from __future__ import annotations

import uuid
from datetime import timedelta
from typing import Annotated
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Request
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel
from sqlalchemy import select

from app.api.deps import (
    Session,
    bearer_auth,
    device_auth,
    get_current_user,
    get_device,
    membership_for,
    utcnow,
)
from app.errors import AppError, ErrorResponse, not_found
from app.models import CareCircleMember, Reminder, ReminderEvent
from app.schemas.devices import HeartbeatOut
from app.schemas.location import FakeLocationIn
from app.services import geofence
from app.services.location import apply_point, lock_recipient, track_of, zone_of
from app.services.reminders import lock_recipient_for_reminders, mark_missed
from app.services.telegram import deliver

router = APIRouter(
    prefix="/dev",
    tags=["dev"],
    responses={
        401: {"model": ErrorResponse, "description": "Нужен токен устройства или вход семьи"},
        404: {"model": ErrorResponse, "description": "Демо-режим выключен или чужой подопечный"},
    },
)

DEMO_TITLE = "Демо эскертме"


class DemoIn(BaseModel):
    """`recipient_id` — только для входа семьи; с токеном устройства берётся из токена."""

    recipient_id: uuid.UUID | None = None


class DemoEventOut(BaseModel):
    event_id: uuid.UUID


DeviceToken = Annotated[str | None, Depends(device_auth)]
Bearer = Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_auth)]


async def resolve_recipient(
    request: Request,
    session: Session,
    recipient_id: uuid.UUID | None,
    x_device_token: str | None,
    authorization: HTTPAuthorizationCredentials | None,
) -> uuid.UUID:
    if x_device_token:
        return (await get_device(session, x_device_token)).recipient_id
    user = await get_current_user(request, request.app.state.token_verifier, authorization)
    if recipient_id is None:
        raise AppError(422, "VALIDATION_ERROR", "recipient_id is required")
    return (await membership_for(session, recipient_id, user.id)).recipient_id


async def demo_recipient(
    request: Request,
    session: Session,
    body: DemoIn | None = None,
    x_device_token: DeviceToken = None,
    authorization: Bearer = None,
) -> uuid.UUID:
    recipient_id = body.recipient_id if body is not None else None
    return await resolve_recipient(request, session, recipient_id, x_device_token, authorization)


DemoRecipient = Annotated[uuid.UUID, Depends(demo_recipient)]


async def _medication_reminder(session: Session, recipient_id: uuid.UUID, local_hhmm: str) -> Reminder:
    """Первое активное напоминание о лекарстве; если его нет — «Демо эскертме» (ТЗ 10.1)."""
    reminder = await session.scalar(
        select(Reminder)
        .where(
            Reminder.recipient_id == recipient_id, Reminder.kind == "medication", Reminder.active.is_(True)
        )
        .order_by(Reminder.created_at, Reminder.id)
        .limit(1)
        .with_for_update(key_share=True)
    )
    if reminder is not None:
        return reminder
    owner = await session.scalar(
        select(CareCircleMember.user_id).where(
            CareCircleMember.recipient_id == recipient_id, CareCircleMember.role == "owner"
        )
    )
    if owner is None:
        raise not_found()
    # Неактивное: демо не должно добавлять подопечному ежедневное расписание.
    reminder = Reminder(
        recipient_id=recipient_id,
        kind="medication",
        title=DEMO_TITLE,
        times=[local_hhmm],
        active=False,
        created_by=owner,
    )
    session.add(reminder)
    await session.flush()
    return reminder


@router.post("/reminder-now", response_model=DemoEventOut, status_code=201)
async def reminder_now(recipient_id: DemoRecipient, session: Session) -> DemoEventOut:
    """Событие «сейчас» — телефон сразу открывает `/app/reminder/:eventId`."""
    timezone = await lock_recipient_for_reminders(session, recipient_id)
    if timezone is None:
        raise not_found()
    now = utcnow()
    reminder = await _medication_reminder(
        session, recipient_id, now.astimezone(ZoneInfo(timezone)).strftime("%H:%M")
    )
    event = ReminderEvent(
        reminder_id=reminder.id,
        recipient_id=recipient_id,
        scheduled_for=now,
        status="notified",
        notified_at=now,
    )
    session.add(event)
    await session.commit()
    return DemoEventOut(event_id=event.id)


@router.post("/missed-now", response_model=DemoEventOut, status_code=201)
async def missed_now(recipient_id: DemoRecipient, session: Session, request: Request) -> DemoEventOut:
    """Пропущенное лекарство: `missed`, тревога `missed_reminder` и Telegram кругу (как в тике, ТЗ 8.7.3)."""
    timezone = await lock_recipient_for_reminders(session, recipient_id)
    if timezone is None:
        raise not_found()
    now = utcnow()
    reminder = await _medication_reminder(
        session, recipient_id, now.astimezone(ZoneInfo(timezone)).strftime("%H:%M")
    )
    scheduled = now - timedelta(minutes=reminder.escalate_after_min)
    event = ReminderEvent(
        reminder_id=reminder.id,
        recipient_id=recipient_id,
        scheduled_for=scheduled,
        notified_at=scheduled,
    )
    event.id = uuid.uuid4()
    alert, message = mark_missed(event, reminder.title, timezone, now)
    session.add_all([event, alert])
    await session.commit()
    await deliver(session, request.app.state.telegram, [message])
    return DemoEventOut(event_id=event.id)


@router.post("/fake-location", response_model=HeartbeatOut)
async def fake_location(
    body: FakeLocationIn,
    request: Request,
    session: Session,
    x_device_token: DeviceToken = None,
    authorization: Bearer = None,
) -> HeartbeatOut:
    """Подставить точку и прогнать её через геозону, как heartbeat (ТЗ 8.9.2, 10.1).

    Выход подтверждается двумя точками с интервалом ≥ 60 с. Чтобы одна кнопка в демо давала
    тревогу, точка, которая только начала бы выход, сначала записывается минутой раньше —
    «телефон простоял там минуту» — и затем сейчас (TODO(QUESTION-15)).
    """
    rid = await resolve_recipient(request, session, body.recipient_id, x_device_token, authorization)
    recipient = await lock_recipient(session, rid)
    if recipient is None:
        raise not_found()
    now = utcnow()
    point = geofence.Point(body.lat, body.lng, body.accuracy)
    earlier = now - geofence.EXIT_CONFIRM_AFTER
    tz = ZoneInfo(recipient.timezone)
    probe = geofence.step(track_of(recipient), zone_of(recipient), point, earlier, tz)
    messages = []
    if recipient.outside_candidate_since is None and probe.track.candidate_since is not None:
        messages += await apply_point(session, recipient, point, earlier)
    messages += await apply_point(session, recipient, point, now)
    state = recipient.geofence_state
    await session.commit()
    await deliver(session, request.app.state.telegram, messages)
    return HeartbeatOut(geofence_state=state)  # type: ignore[arg-type]
