"""Сообщение дня и голосовые открытки в кабинете семьи (ТЗ 8.18.1, 8.18.2, 10.3). Чужое — 404."""

from __future__ import annotations

import asyncio
import logging
import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, File, Form, Query, Request, Response, UploadFile
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError

from app.api.deps import CurrentUser, Member, Session
from app.errors import AppError, ErrorResponse, not_found
from app.middleware import BodySizeLimitRoute
from app.models import CareCircleMember, CareRecipient, FamilyMessage, Profile
from app.schemas.messages import MessageKind, MessageOut
from app.services import media
from app.services.messages import (
    DAY_NOTE_MAX_CHARS,
    DAY_NOTE_VOICE_SECONDS,
    MAX_SHOW_DAYS,
    POSTCARD_TEXT_MAX_CHARS,
    POSTCARD_VOICE_MAX_BYTES,
    POSTCARD_VOICE_SECONDS,
    end_of_local_day,
    family_messages,
    message_out,
)
from app.services.storage import Storage, StorageError, recipient_prefix

log = logging.getLogger(__name__)

UPLOAD_OVERHEAD = 64 * 1024
MAX_BODY = POSTCARD_VOICE_MAX_BYTES + media.PHOTO_MAX_BYTES + UPLOAD_OVERHEAD
SHOW_UNTIL_DOC = "По умолчанию: сообщение дня — до конца местного дня, открытка — без срока"
VOICE_DOC = "Голос: сообщение дня ≤ 20 с, открытка ≤ 60 с"

router = APIRouter(
    tags=["messages"],
    route_class=BodySizeLimitRoute,
    responses={413: {"model": ErrorResponse, "description": "Файл или тело запроса слишком большие"}},
)


def _now() -> datetime:
    return datetime.now(UTC)


def _storage(request: Request) -> Storage:
    return request.app.state.storage


async def _read(file: UploadFile, limit: int) -> bytes:
    data = await file.read(limit + 1)
    if len(data) > limit:
        raise AppError(413, "FILE_TOO_LARGE", "File is too large")
    return data


def _text(kind: str, raw: str | None) -> str | None:
    text = (raw or "").strip()
    if "\x00" in text:
        raise AppError(422, "INVALID_TEXT", "Text contains a NUL character")
    if kind == "day_note":
        if not text:
            raise AppError(422, "TEXT_REQUIRED", "A day note needs text")
        if len(text) > DAY_NOTE_MAX_CHARS:
            raise AppError(422, "TEXT_TOO_LONG", f"A day note is at most {DAY_NOTE_MAX_CHARS} characters")
    elif len(text) > POSTCARD_TEXT_MAX_CHARS:
        raise AppError(422, "TEXT_TOO_LONG", f"A caption is at most {POSTCARD_TEXT_MAX_CHARS} characters")
    return text or None


def _show_until(kind: str, value: datetime | None, timezone: str, now: datetime) -> datetime | None:
    if value is None:
        # По умолчанию сообщение дня — до конца местного дня, открытка — без срока (ТЗ 8.18).
        return end_of_local_day(now, timezone) if kind == "day_note" else None
    if value.tzinfo is None:
        raise AppError(422, "TIMEZONE_REQUIRED", "show_until must include a timezone offset")
    if value <= now or value > now + timedelta(days=MAX_SHOW_DAYS):
        raise AppError(422, "INVALID_SHOW_UNTIL", f"show_until must be in the next {MAX_SHOW_DAYS} days")
    return value


async def _voice(file: UploadFile, kind: str) -> media.Audio:
    seconds, limit = (
        (DAY_NOTE_VOICE_SECONDS, media.VOICE_MAX_BYTES)
        if kind == "day_note"
        else (POSTCARD_VOICE_SECONDS, POSTCARD_VOICE_MAX_BYTES)
    )
    raw = await _read(file, limit)
    try:
        return await media.transcode_voice(raw, file.content_type or "", seconds, limit)
    except media.MediaUnavailable as exc:
        raise AppError(503, "MEDIA_UNAVAILABLE", "Audio processing is not available") from exc
    except media.MediaTooLong as exc:
        raise AppError(422, "VOICE_TOO_LONG", f"Voice message must be {seconds} seconds or shorter") from exc
    except media.MediaError as exc:
        raise AppError(422, "INVALID_AUDIO", "File is not a supported audio recording") from exc


async def _photo(file: UploadFile) -> bytes:
    raw = await _read(file, media.PHOTO_MAX_BYTES)
    try:
        return await asyncio.to_thread(media.process_photo, raw, file.content_type or "")
    except media.MediaError as exc:
        raise AppError(422, "INVALID_IMAGE", "File is not a supported image") from exc


async def _forget(storage: Storage, paths: list[str]) -> None:
    try:
        await storage.delete(paths)
    except StorageError:
        log.warning("message files were not deleted: %s", paths)


@router.get("/recipients/{rid}/messages", response_model=list[MessageOut])
async def list_messages(
    member: Member,
    session: Session,
    request: Request,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> list[MessageOut]:
    """Сообщения дня и открытки, свежие сверху, с отметкой «прослушано» (ТЗ 6.1, `/messages`)."""
    return await family_messages(session, _storage(request), member.recipient_id, _now(), limit)


@router.post(
    "/recipients/{rid}/messages",
    response_model=MessageOut,
    status_code=201,
    max_body_size=MAX_BODY,
    responses={503: {"model": ErrorResponse, "description": "Хранилище или обработка аудио недоступны"}},
)
async def create_message(
    member: Member,
    session: Session,
    request: Request,
    kind: Annotated[MessageKind, Form()] = "day_note",
    text: Annotated[str | None, Form(max_length=POSTCARD_TEXT_MAX_CHARS * 4)] = None,
    show_until: Annotated[datetime | None, Form(description=SHOW_UNTIL_DOC)] = None,
    voice: Annotated[UploadFile | None, File(description=VOICE_DOC)] = None,
    photo: Annotated[UploadFile | None, File(description="Фото к открытке, ≤ 5 МБ")] = None,
) -> MessageOut:
    """Сообщение дня (текст ≤ 140, голос по желанию) или открытка (голос обязателен, фото по желанию)."""
    now = _now()
    timezone = await session.scalar(
        select(CareRecipient.timezone).where(CareRecipient.id == member.recipient_id)
    )
    if timezone is None:
        raise not_found()
    body = _text(kind, text)
    until = _show_until(kind, show_until, timezone, now)
    if kind == "day_note" and photo is not None:
        raise AppError(422, "PHOTO_ONLY_FOR_POSTCARD", "Photos are only for postcards")
    if kind == "postcard" and voice is None:
        raise AppError(422, "VOICE_REQUIRED", "A postcard needs a voice recording")
    author = await session.scalar(select(Profile.full_name).where(Profile.id == member.user_id))
    await session.rollback()  # не держим соединение, пока перекодируем файлы

    async with request.app.state.reminder_media_slots:
        audio = await _voice(voice, kind) if voice is not None else None
        jpeg = await _photo(photo) if photo is not None else None

    message_id = uuid.uuid4()
    folder = f"{recipient_prefix(member.recipient_id)}messages/{message_id}"
    uploads = [
        *([(f"{folder}.{audio.extension}", audio.data, audio.content_type)] if audio else []),
        *([(f"{folder}.jpg", jpeg, "image/jpeg")] if jpeg is not None else []),
    ]
    storage = _storage(request)
    stored: list[str] = []
    try:
        for path, data, mime in uploads:
            stored.append(path)  # таймаут мог случиться уже после записи объекта
            await storage.upload(path, data, mime)
    except StorageError as exc:
        await _forget(storage, stored)
        raise AppError(503, "STORAGE_UNAVAILABLE", "File storage is not available") from exc

    message = FamilyMessage(
        id=message_id,
        recipient_id=member.recipient_id,
        author=member.user_id,
        kind=kind,
        text=body,
        voice_path=uploads[0][0] if audio else None,
        photo_path=f"{folder}.jpg" if jpeg is not None else None,
        show_from=now,
        show_until=until,
        created_at=now,
    )
    session.add(message)
    try:
        await session.commit()
    except SQLAlchemyError:
        await session.rollback()
        saved = await session.scalar(select(FamilyMessage.id).where(FamilyMessage.id == message_id))
        if saved is None:
            await _forget(storage, stored)
        raise
    urls = await storage.signed_urls(stored)
    return message_out(message, author, urls, now)


@router.delete(
    "/messages/{message_id}",
    status_code=204,
    response_class=Response,
    responses={503: {"model": ErrorResponse, "description": "Хранилище файлов недоступно"}},
)
async def delete_message(
    message_id: uuid.UUID, user: CurrentUser, session: Session, request: Request
) -> Response:
    """Удалить сообщение вместе с файлами (ТЗ 10.3)."""
    message = await session.scalar(
        select(FamilyMessage)
        .join(CareCircleMember, CareCircleMember.recipient_id == FamilyMessage.recipient_id)
        .where(FamilyMessage.id == message_id, CareCircleMember.user_id == user.id)
        .with_for_update(of=FamilyMessage)
    )
    if message is None:
        raise not_found()
    files = [p for p in (message.voice_path, message.photo_path) if p]
    try:
        await _storage(request).delete(files)
    except StorageError as exc:
        raise AppError(503, "STORAGE_UNAVAILABLE", "File storage is not available") from exc
    await session.delete(message)
    await session.commit()
    return Response(status_code=204)
