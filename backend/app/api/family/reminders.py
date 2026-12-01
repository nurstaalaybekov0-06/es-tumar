"""Напоминания в кабинете семьи (ТЗ 8.7.1, 8.7.5, 10.3). Любой участник круга; чужое — 404."""

from __future__ import annotations

import asyncio
import logging
import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, File, Query, Request, Response, UploadFile
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from app.api.deps import CurrentUser, Member, Session
from app.errors import AppError, ErrorResponse, not_found
from app.middleware import MAX_JSON_BODY, BodySizeLimitRoute
from app.models import CareCircleMember, CareRecipient, Reminder, ReminderEvent
from app.schemas.reminders import (
    ReminderCreate,
    ReminderEventOut,
    ReminderEventsOut,
    ReminderOut,
    ReminderPatch,
    check_drugs,
)
from app.services import media
from app.services.reminders import adherence, ensure_events, lock_recipient_for_reminders, regenerate_events
from app.services.storage import Storage, StorageError, recipient_prefix

log = logging.getLogger(__name__)

UPLOAD_OVERHEAD = 64 * 1024  # заголовки multipart поверх самого файла
EVENTS_DEFAULT_PAST = timedelta(days=14)  # история за 14 дней (ТЗ 6, `/reminders`)
EVENTS_DEFAULT_AHEAD = timedelta(days=2)
EVENTS_MAX_RANGE = timedelta(days=62)
CONFIRM_AHEAD = timedelta(hours=1)  # отметить заранее можно только ближайшее событие
SCHEDULE_FIELDS = {"times", "days_of_week", "active"}

router = APIRouter(
    tags=["reminders"],
    route_class=BodySizeLimitRoute,
    responses={413: {"model": ErrorResponse, "description": "Файл или тело запроса слишком большие"}},
)


def _now() -> datetime:
    return datetime.now(UTC)


def _storage(request: Request) -> Storage:
    return request.app.state.storage


async def _timezone(session: AsyncSession, recipient_id: uuid.UUID) -> str:
    tz = await session.scalar(select(CareRecipient.timezone).where(CareRecipient.id == recipient_id))
    if tz is None:
        raise not_found()
    return tz


async def _own_reminder(
    session: AsyncSession, reminder_id: uuid.UUID, user: CurrentUser, *, lock: bool = False
) -> Reminder:
    query = (
        select(Reminder)
        .join(CareCircleMember, CareCircleMember.recipient_id == Reminder.recipient_id)
        .where(Reminder.id == reminder_id, CareCircleMember.user_id == user.id)
    )
    if lock:
        recipient_id = await session.scalar(query.with_only_columns(Reminder.recipient_id))
        if recipient_id is None or await lock_recipient_for_reminders(session, recipient_id) is None:
            raise not_found()
        query = query.with_for_update(of=Reminder, key_share=True).execution_options(populate_existing=True)
    reminder = await session.scalar(query)
    if reminder is None:
        raise not_found()
    return reminder


async def _out(storage: Storage, reminders: list[Reminder]) -> list[ReminderOut]:
    paths = [p for r in reminders for p in (r.photo_path, r.voice_note_path) if p]
    urls = await storage.signed_urls(paths)
    return [
        ReminderOut(
            id=r.id,
            recipient_id=r.recipient_id,
            kind=r.kind,  # type: ignore[arg-type]
            title=r.title,
            dose_note=r.dose_note,
            drugs=r.drugs,
            times=r.times,
            days_of_week=r.days_of_week,
            requires_confirmation=r.requires_confirmation,
            escalate_after_min=r.escalate_after_min,
            active=r.active,
            photo_url=urls.get(r.photo_path) if r.photo_path else None,
            voice_url=urls.get(r.voice_note_path) if r.voice_note_path else None,
            created_at=r.created_at,
            updated_at=r.updated_at,
        )
        for r in reminders
    ]


@router.get("/recipients/{rid}/reminders", response_model=list[ReminderOut])
async def list_reminders(member: Member, session: Session, request: Request) -> list[ReminderOut]:
    rows = (
        await session.scalars(
            select(Reminder)
            .where(Reminder.recipient_id == member.recipient_id)
            .order_by(Reminder.active.desc(), Reminder.times[1], Reminder.created_at)
        )
    ).all()
    return await _out(_storage(request), list(rows))


@router.post(
    "/recipients/{rid}/reminders", response_model=ReminderOut, status_code=201, max_body_size=MAX_JSON_BODY
)
async def create_reminder(
    body: ReminderCreate, member: Member, session: Session, request: Request
) -> ReminderOut:
    if await lock_recipient_for_reminders(session, member.recipient_id) is None:
        raise not_found()
    now = _now()
    reminder = Reminder(
        recipient_id=member.recipient_id,
        created_by=member.user_id,
        created_at=now,
        updated_at=now,
        **body.model_dump(mode="json"),
    )
    session.add(reminder)
    await session.flush()
    # Прошедшее сегодня время не создаётся — иначе оно сразу ушло бы семье как «пропущенное» (ТЗ 8.7.3).
    await ensure_events(session, reminder, now)
    await session.commit()
    return (await _out(_storage(request), [reminder]))[0]


@router.patch("/reminders/{reminder_id}", response_model=ReminderOut, max_body_size=MAX_JSON_BODY)
async def patch_reminder(
    reminder_id: uuid.UUID, body: ReminderPatch, user: CurrentUser, session: Session, request: Request
) -> ReminderOut:
    reminder = await _own_reminder(session, reminder_id, user, lock=True)
    changes = body.model_dump(mode="json", exclude_unset=True)
    try:
        check_drugs(changes.get("kind", reminder.kind), changes.get("drugs", reminder.drugs))
    except ValueError as exc:
        raise AppError(422, "DRUGS_ONLY_FOR_MEDICATION", str(exc)) from exc
    schedule_changed = any(
        field in changes and changes[field] != getattr(reminder, field) for field in SCHEDULE_FIELDS
    )
    for field, value in changes.items():
        setattr(reminder, field, value)
    now = _now()
    reminder.updated_at = now
    if schedule_changed:
        await regenerate_events(session, reminder, await _timezone(session, reminder.recipient_id), now)
    await session.commit()
    return (await _out(_storage(request), [reminder]))[0]


@router.delete(
    "/reminders/{reminder_id}",
    status_code=204,
    response_class=Response,
    responses={503: {"model": ErrorResponse, "description": "Хранилище файлов недоступно"}},
)
async def delete_reminder(
    reminder_id: uuid.UUID, user: CurrentUser, session: Session, request: Request
) -> Response:
    reminder = await _own_reminder(session, reminder_id, user, lock=True)
    files = [p for p in (reminder.photo_path, reminder.voice_note_path) if p]
    try:
        await _storage(request).delete(files)
    except StorageError as exc:
        raise AppError(503, "STORAGE_UNAVAILABLE", "File storage is not available") from exc
    await session.delete(reminder)  # события удаляются каскадом
    await session.commit()
    return Response(status_code=204)


async def _forget(storage: Storage, paths: list[str]) -> None:
    """Старые файлы удаляем после коммита; сбой хранилища не должен ломать сохранение."""
    try:
        await storage.delete(paths)
    except StorageError:
        log.warning("reminder files were not deleted: %s", paths)


async def _read(file: UploadFile, limit: int) -> bytes:
    data = await file.read(limit + 1)
    if len(data) > limit:
        raise AppError(413, "FILE_TOO_LARGE", "File is too large")
    return data


async def _replace_file(
    session: AsyncSession,
    request: Request,
    reminder_id: uuid.UUID,
    user: CurrentUser,
    field: InstrumentedAttribute[str | None],
    folder: str,
    data: bytes,
    ext: str,
    mime: str,
) -> ReminderOut:
    reminder = await _own_reminder(session, reminder_id, user, lock=True)
    storage = _storage(request)
    path = f"{recipient_prefix(reminder.recipient_id)}{folder}/{uuid.uuid4()}.{ext}"
    old = getattr(reminder, field.key)
    setattr(reminder, field.key, path)
    reminder.updated_at = _now()
    await session.flush()
    try:
        await storage.upload(path, data, mime)
    except StorageError as exc:
        await _forget(storage, [path])  # Таймаут мог произойти после записи объекта.
        raise AppError(503, "STORAGE_UNAVAILABLE", "File storage is not available") from exc
    try:
        await session.commit()
    except SQLAlchemyError:
        # При разрыве связи во время COMMIT сначала выясняем, ссылается ли БД на файл.
        try:
            await session.rollback()
            saved = await session.scalar(select(field).where(Reminder.id == reminder_id))
        except SQLAlchemyError:
            log.warning("could not verify reminder file after commit failure: %s", path)
        else:
            if saved != path:
                await _forget(storage, [path])
        raise
    if old:
        await _forget(storage, [old])
    return (await _out(storage, [reminder]))[0]


@router.post(
    "/reminders/{reminder_id}/photo",
    response_model=ReminderOut,
    max_body_size=media.PHOTO_MAX_BYTES + UPLOAD_OVERHEAD,
    responses={503: {"model": ErrorResponse, "description": "Хранилище файлов недоступно"}},
)
async def upload_photo(
    reminder_id: uuid.UUID,
    file: Annotated[UploadFile, File(description="Фото таблеток или упаковки, ≤ 5 МБ")],
    user: CurrentUser,
    session: Session,
    request: Request,
) -> ReminderOut:
    """Фото: JPEG q85, ≤ 1280 px, без EXIF (ТЗ 8.7.1, 12)."""
    await _own_reminder(session, reminder_id, user)
    await session.rollback()
    try:
        async with request.app.state.reminder_media_slots:
            raw = await _read(file, media.PHOTO_MAX_BYTES)
            jpeg = await asyncio.to_thread(media.process_photo, raw, file.content_type or "")
    except media.MediaError as exc:
        raise AppError(422, "INVALID_IMAGE", "File is not a supported image") from exc
    return await _replace_file(
        session, request, reminder_id, user, Reminder.photo_path, "reminders", jpeg, "jpg", "image/jpeg"
    )


@router.post(
    "/reminders/{reminder_id}/voice",
    response_model=ReminderOut,
    max_body_size=media.VOICE_MAX_BYTES + UPLOAD_OVERHEAD,
    responses={503: {"model": ErrorResponse, "description": "Хранилище или обработка аудио недоступны"}},
)
async def upload_voice(
    reminder_id: uuid.UUID,
    file: Annotated[UploadFile, File(description="Голосовое сообщение семьи, ≤ 2 МБ и ≤ 20 с")],
    user: CurrentUser,
    session: Session,
    request: Request,
) -> ReminderOut:
    """Голос семьи → m4a (AAC), ≤ 20 с (ТЗ 8.7.1, 9)."""
    await _own_reminder(session, reminder_id, user)
    await session.rollback()
    try:
        async with request.app.state.reminder_media_slots:
            raw = await _read(file, media.VOICE_MAX_BYTES)
            audio = await media.transcode_voice(raw, file.content_type or "")
    except media.MediaUnavailable as exc:
        raise AppError(503, "MEDIA_UNAVAILABLE", "Audio processing is not available") from exc
    except media.MediaTooLong as exc:
        raise AppError(422, "VOICE_TOO_LONG", "Voice message must be 20 seconds or shorter") from exc
    except media.MediaError as exc:
        raise AppError(422, "INVALID_AUDIO", "File is not a supported audio recording") from exc
    return await _replace_file(
        session,
        request,
        reminder_id,
        user,
        Reminder.voice_note_path,
        "voice",
        audio.data,
        audio.extension,
        audio.content_type,
    )


@router.get("/recipients/{rid}/reminder-events", response_model=ReminderEventsOut)
async def list_events(
    member: Member,
    session: Session,
    from_: Annotated[datetime | None, Query(alias="from", description="По умолчанию — 14 дней назад")] = None,
    to: Annotated[datetime | None, Query(description="По умолчанию — через 2 дня")] = None,
) -> ReminderEventsOut:
    now = _now()
    start = from_ or now - EVENTS_DEFAULT_PAST
    end = to or now + EVENTS_DEFAULT_AHEAD
    if start.tzinfo is None or end.tzinfo is None:
        raise AppError(422, "TIMEZONE_REQUIRED", "from and to must include a timezone offset")
    if end < start or end - start > EVENTS_MAX_RANGE:
        raise AppError(422, "INVALID_RANGE", "Range must be positive and at most 62 days")
    rows = await session.execute(
        select(ReminderEvent, Reminder.kind, Reminder.title)
        .join(Reminder, Reminder.id == ReminderEvent.reminder_id)
        .where(
            ReminderEvent.recipient_id == member.recipient_id, ReminderEvent.scheduled_for.between(start, end)
        )
        .order_by(ReminderEvent.scheduled_for, Reminder.title)
    )
    week, month = await adherence(session, member.recipient_id, now)
    return ReminderEventsOut(
        events=[_event_out(event, kind, title) for event, kind, title in rows.tuples()],
        adherence_7d=week,
        adherence_30d=month,
    )


def _event_out(event: ReminderEvent, kind: str, title: str) -> ReminderEventOut:
    return ReminderEventOut(
        id=event.id,
        reminder_id=event.reminder_id,
        kind=kind,  # type: ignore[arg-type]
        title=title,
        scheduled_for=event.scheduled_for,
        status=event.status,  # type: ignore[arg-type]
        notified_at=event.notified_at,
        snoozed_until=event.snoozed_until,
        confirmed_at=event.confirmed_at,
        confirmed_by=event.confirmed_by,  # type: ignore[arg-type]
        escalated_at=event.escalated_at,
        late=event.status == "confirmed" and event.escalated_at is not None,
    )


@router.post("/reminder-events/{event_id}/confirm", response_model=ReminderEventOut)
async def confirm_event(event_id: uuid.UUID, user: CurrentUser, session: Session) -> ReminderEventOut:
    """«Отметить вручную» (ТЗ 8.7.5): `confirmed_by = family`; повтор ничего не меняет."""
    row = (
        (
            await session.execute(
                select(ReminderEvent, Reminder.kind, Reminder.title)
                .join(Reminder, Reminder.id == ReminderEvent.reminder_id)
                .join(CareCircleMember, CareCircleMember.recipient_id == ReminderEvent.recipient_id)
                .where(ReminderEvent.id == event_id, CareCircleMember.user_id == user.id)
                .with_for_update(of=ReminderEvent)
            )
        )
        .tuples()
        .one_or_none()
    )
    if row is None:
        raise not_found()
    event, kind, title = row
    now = _now()
    if event.status != "confirmed":
        if event.scheduled_for > now + CONFIRM_AHEAD:
            raise AppError(409, "EVENT_NOT_DUE", "This reminder is not due yet")
        event.status = "confirmed"
        event.confirmed_at = now
        event.confirmed_by = "family"
        event.snoozed_until = None
        await session.commit()
    return _event_out(event, kind, title)
