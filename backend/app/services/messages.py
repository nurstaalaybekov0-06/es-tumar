"""Сообщение дня и открытки: сроки показа и выборка для телефона (ТЗ 8.18). Время — аргументом `now`."""

from __future__ import annotations

import uuid
from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import ColumnElement, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import FamilyMessage, Profile
from app.schemas.messages import DeviceMessageOut, MessageOut
from app.services.storage import Storage

DAY_NOTE_MAX_CHARS = 140  # ТЗ 8.18.1
POSTCARD_TEXT_MAX_CHARS = 300  # ограничение таблицы family_messages
DAY_NOTE_VOICE_SECONDS = 20  # ТЗ 8.18.1
POSTCARD_VOICE_SECONDS = 60  # ТЗ 8.18.2
POSTCARD_VOICE_MAX_BYTES = 6 * 1024 * 1024  # 60 с несжатого WAV из старого браузера
MAX_SHOW_DAYS = 30  # «до даты» — не дальше месяца
DEVICE_DAY_NOTES = 3  # ТЗ 8.18.1: до 3 активных на главном экране


def end_of_local_day(now: datetime, timezone: str) -> datetime:
    """Срок показа по умолчанию — до конца сегодняшнего местного дня (ТЗ 8.18.1)."""
    tz = ZoneInfo(timezone)
    return datetime.combine(now.astimezone(tz).date() + timedelta(days=1), time.min, tz)


def is_active(message: FamilyMessage, now: datetime) -> bool:
    if message.show_from > now or (message.show_until is not None and message.show_until <= now):
        return False
    return message.kind == "day_note" or message.played_at is None


def _shown(now: datetime) -> ColumnElement[bool]:
    return (FamilyMessage.show_from <= now) & or_(
        FamilyMessage.show_until.is_(None), FamilyMessage.show_until > now
    )


async def _signed(storage: Storage, messages: list[FamilyMessage]) -> dict[str, str]:
    return await storage.signed_urls([p for m in messages for p in (m.voice_path, m.photo_path) if p])


async def family_messages(
    session: AsyncSession, storage: Storage, recipient_id: uuid.UUID, now: datetime, limit: int
) -> list[MessageOut]:
    rows = (
        (
            await session.execute(
                select(FamilyMessage, Profile.full_name)
                .outerjoin(Profile, Profile.id == FamilyMessage.author)
                .where(FamilyMessage.recipient_id == recipient_id)
                .order_by(FamilyMessage.created_at.desc(), FamilyMessage.id)
                .limit(limit)
            )
        )
        .tuples()
        .all()
    )
    urls = await _signed(storage, [m for m, _ in rows])
    return [message_out(m, name, urls, now) for m, name in rows]


def message_out(m: FamilyMessage, author_name: str | None, urls: dict[str, str], now: datetime) -> MessageOut:
    return MessageOut(
        id=m.id,
        kind=m.kind,  # type: ignore[arg-type]
        text=m.text,
        voice_url=urls.get(m.voice_path) if m.voice_path else None,
        photo_url=urls.get(m.photo_path) if m.photo_path else None,
        author_name=author_name,
        show_from=m.show_from,
        show_until=m.show_until,
        played_at=m.played_at,
        active=is_active(m, now),
        created_at=m.created_at,
    )


async def device_messages(
    session: AsyncSession, storage: Storage, recipient_id: uuid.UUID, now: datetime
) -> list[DeviceMessageOut]:
    """До 3 активных сообщений дня (свежие сверху) и непрослушанные открытки (ТЗ 8.18, 10.6)."""
    base = (
        select(FamilyMessage, Profile.full_name)
        .outerjoin(Profile, Profile.id == FamilyMessage.author)
        .where(FamilyMessage.recipient_id == recipient_id, _shown(now))
        .order_by(FamilyMessage.show_from.desc(), FamilyMessage.created_at.desc(), FamilyMessage.id)
    )
    notes = (
        (await session.execute(base.where(FamilyMessage.kind == "day_note").limit(DEVICE_DAY_NOTES)))
        .tuples()
        .all()
    )
    cards = (
        (
            await session.execute(
                base.where(FamilyMessage.kind == "postcard", FamilyMessage.played_at.is_(None))
            )
        )
        .tuples()
        .all()
    )
    rows = [*notes, *cards]
    urls = await _signed(storage, [m for m, _ in rows])
    return [
        DeviceMessageOut(
            id=m.id,
            kind=m.kind,  # type: ignore[arg-type]
            text=m.text,
            voice_url=urls.get(m.voice_path) if m.voice_path else None,
            photo_url=urls.get(m.photo_path) if m.photo_path else None,
            author_name=name,
            created_at=m.created_at,
            played_at=m.played_at,
        )
        for m, name in rows
    ]
