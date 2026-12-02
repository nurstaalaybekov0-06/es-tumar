"""Сообщения семьи на телефоне пожилого: отметка «прослушано» (ТЗ 8.18, 10.6)."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from fastapi import APIRouter
from sqlalchemy import func, update

from app.api.deps import CurrentDevice, Session
from app.errors import not_found
from app.models import FamilyMessage
from app.schemas.messages import PlayedOut

router = APIRouter(prefix="/device", tags=["device"])


def _now() -> datetime:
    return datetime.now(UTC)


@router.post("/messages/{message_id}/played", response_model=PlayedOut)
async def message_played(message_id: uuid.UUID, device: CurrentDevice, session: Session) -> PlayedOut:
    """Голос сообщения дня или открытку прослушали; повтор сохраняет первое время."""
    played_at = await session.scalar(
        update(FamilyMessage)
        .where(FamilyMessage.id == message_id, FamilyMessage.recipient_id == device.recipient_id)
        .values(played_at=func.coalesce(FamilyMessage.played_at, _now()))
        .returning(FamilyMessage.played_at)
    )
    if played_at is None:
        raise not_found()
    await session.commit()
    return PlayedOut(played_at=played_at)
