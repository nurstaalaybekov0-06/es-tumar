"""Родные: ответы с подписанными ссылками для кабинета и телефона (ТЗ 8.10, 10.3, 10.6)."""

from __future__ import annotations

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Relative
from app.schemas.relatives import DeviceRelativeOut, RelativeOut
from app.services.storage import Storage


def relative_files(relative: Relative) -> list[str]:
    return [p for p in (*relative.photo_paths, relative.avatar_path, relative.voice_note_path) if p]


async def relatives_out(storage: Storage, relatives: list[Relative]) -> list[RelativeOut]:
    urls = await storage.signed_urls([p for r in relatives for p in relative_files(r)])
    return [
        RelativeOut(
            id=r.id,
            recipient_id=r.recipient_id,
            name=r.name,
            relation=r.relation,  # type: ignore[arg-type]
            phone=r.phone,
            is_emergency=r.is_emergency,
            note=r.note,
            sort_order=r.sort_order,
            photo_urls=[urls[p] for p in r.photo_paths if p in urls],
            avatar_url=urls.get(r.avatar_path) if r.avatar_path else None,
            voice_url=urls.get(r.voice_note_path) if r.voice_note_path else None,
            created_at=r.created_at,
            updated_at=r.updated_at,
        )
        for r in relatives
    ]


async def device_relatives(
    session: AsyncSession, storage: Storage, recipient_id: uuid.UUID
) -> list[DeviceRelativeOut]:
    """Родные для телефона: экстренные первыми, затем по порядку семьи (SOS звонит первому)."""
    rows = list(
        await session.scalars(
            select(Relative)
            .where(Relative.recipient_id == recipient_id)
            .order_by(Relative.is_emergency.desc(), Relative.sort_order, Relative.created_at, Relative.id)
        )
    )
    paths = [p for r in rows for p in (r.avatar_path, r.voice_note_path) if p]
    urls = await storage.signed_urls(paths)
    return [
        DeviceRelativeOut(
            id=r.id,
            name=r.name,
            relation=r.relation,  # type: ignore[arg-type]
            phone=r.phone,
            is_emergency=r.is_emergency,
            note=r.note,
            avatar_url=urls.get(r.avatar_path) if r.avatar_path else None,
            voice_url=urls.get(r.voice_note_path) if r.voice_note_path else None,
        )
        for r in rows
    ]
