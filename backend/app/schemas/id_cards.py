"""Карточка «Если я потерялся» и страница нашедшего (ТЗ 8.17, 10.1, 10.4a; задача 5.4)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StringConstraints,
    field_validator,
    model_validator,
)

from app.schemas.account import Phone
from app.schemas.devices import Lat, Lng
from app.schemas.location import Accuracy
from app.schemas.relatives import Relation
from app.services.idcard import MAX_CARD_PHONES, MAX_FINDER_MESSAGE, MAX_SHOWN_NAME

ShownName = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_SHOWN_NAME, pattern=r"^[^\x00]+$"),
]
FinderMessage = Annotated[
    str, StringConstraints(strip_whitespace=True, max_length=MAX_FINDER_MESSAGE, pattern=r"^[^\x00]*$")
]


class IdCardIn(BaseModel):
    """Новая карточка; текущая при этом отзывается (старый QR перестаёт работать)."""

    model_config = ConfigDict(extra="forbid")

    shown_name: ShownName = Field(description="Только имя или как называет семья — без фамилии")
    phone_relative_ids: list[uuid.UUID] = Field(
        min_length=1, max_length=MAX_CARD_PHONES, description="Родные с телефоном, 1–2"
    )
    show_memory_line: StrictBool = False
    show_address: StrictBool = False

    @field_validator("phone_relative_ids")
    @classmethod
    def _unique(cls, value: list[uuid.UUID]) -> list[uuid.UUID]:
        if len(set(value)) != len(value):
            raise ValueError("relatives must not repeat")
        return value


class IdCardOut(BaseModel):
    id: uuid.UUID
    found_url: str
    shown_name: str
    phone_relative_ids: list[uuid.UUID]
    show_memory_line: bool
    show_address: bool
    created_at: datetime
    last_scanned_at: datetime | None


class IdCardScanOut(BaseModel):
    """`view` — страницу открыли; `notify` — нажали «Сообщить родным»."""

    id: int
    card_id: uuid.UUID
    kind: Literal["view", "notify"]
    created_at: datetime
    lat: float | None
    lng: float | None
    accuracy_m: float | None
    finder_phone: str | None = Field(description="Хранится 30 дней")
    message: str | None = Field(description="Хранится 30 дней")


class IdCardState(BaseModel):
    card: IdCardOut | None = Field(description="Действующая карточка или null")
    scans: list[IdCardScanOut] = Field(description="Сканирования всех карточек близкого, новые первыми")


class FoundPhone(BaseModel):
    name: str
    relation: Relation
    phone: str


class FoundOut(BaseModel):
    """Страница нашедшего: без фамилии, медицинских данных и фото; адрес — только если включила семья."""

    shown_name: str
    grammatical_gender: Literal["f", "m"] | None
    phones: list[FoundPhone]
    show_memory_line: bool
    address: str | None


class FoundNotifyIn(BaseModel):
    """«Сообщить родным»: точка телефона нашедшего; без неё запрос тоже уходит."""

    model_config = ConfigDict(extra="forbid")

    lat: Lat | None = None
    lng: Lng | None = None
    accuracy: Accuracy | None = None
    finder_phone: Phone | None = None
    message: FinderMessage | None = None

    @model_validator(mode="after")
    def _normalize(self) -> FoundNotifyIn:
        if (self.lat is None) != (self.lng is None):
            raise ValueError("lat and lng must be set together")
        self.finder_phone = self.finder_phone or None
        self.message = self.message or None
        return self


class FoundNotifyOut(BaseModel):
    received: Literal[True] = True
