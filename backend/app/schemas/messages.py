"""Сообщение дня и голосовые открытки (ТЗ 8.18.1, 8.18.2, 10.3, 10.6)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

MessageKind = Literal["day_note", "postcard"]


class MessageOut(BaseModel):
    """Сообщение в кабинете семьи: что показано на телефоне и когда прослушано."""

    id: uuid.UUID
    kind: MessageKind
    text: str | None
    voice_url: str | None = Field(description="Подписанная ссылка, живёт 1 ч")
    photo_url: str | None = Field(description="Подписанная ссылка, живёт 1 ч")
    author_name: str | None
    show_from: datetime
    show_until: datetime | None = Field(description="null — без срока (открытки)")
    played_at: datetime | None = Field(description="Когда на телефоне прослушали голос")
    active: bool = Field(description="Сейчас показывается на телефоне")
    created_at: datetime


class DeviceMessageOut(BaseModel):
    """Карточка «От семьи» или «Вам письмо» на телефоне пожилого."""

    id: uuid.UUID
    kind: MessageKind
    text: str | None
    voice_url: str | None
    photo_url: str | None
    author_name: str | None
    created_at: datetime
    played_at: datetime | None


class PlayedOut(BaseModel):
    played_at: datetime
