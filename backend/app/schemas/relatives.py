"""Родные близкого: базовый список без фото и лиц (ТЗ 8.10.1, 10.3; задача 5.0)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StringConstraints, model_validator
from pydantic.json_schema import SkipJsonSchema

from app.schemas.account import Phone

# Кем приходится — список из ТЗ 8.10.1; подписи на ru/ky — во фронтенде.
Relation = Literal[
    "grandson",
    "granddaughter",
    "son",
    "daughter",
    "daughter_in_law",
    "son_in_law",
    "brother",
    "sister",
    "spouse",
    "friend",
    "neighbor",
    "other",
]
RelativeName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80, pattern=r"^[^\x00]+$")
]
Note = Annotated[str, StringConstraints(strip_whitespace=True, max_length=300, pattern=r"^[^\x00]*$")]
SortOrder = Annotated[int, Field(strict=True, ge=0, le=1000)]


def _check_emergency_phone(is_emergency: bool | None, phone: str | None) -> None:
    # Экстренный контакт без телефона бесполезен: SOS и «Позвонить» звонят по нему (ТЗ 8.9.1).
    if is_emergency and not phone:
        raise ValueError("an emergency contact needs a phone number")


class RelativeCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: RelativeName
    relation: Relation
    phone: Phone | None = None
    is_emergency: StrictBool = False
    note: Note | None = None
    sort_order: SortOrder = 0
    consent_confirmed: Literal[True] = Field(
        description="«Этот человек согласен…» — без true родного не создать (ТЗ 8.10.1)"
    )

    @model_validator(mode="after")
    def _rules(self) -> RelativeCreate:
        self.phone = self.phone or None
        self.note = self.note or None
        _check_emergency_phone(self.is_emergency, self.phone)
        return self


class RelativePatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: RelativeName | SkipJsonSchema[None] = None
    relation: Relation | SkipJsonSchema[None] = None
    phone: Annotated[Phone | None, Field(description="Пустая строка или null удаляет телефон")] = None
    is_emergency: StrictBool | SkipJsonSchema[None] = None
    note: Note | None = None
    sort_order: SortOrder | SkipJsonSchema[None] = None

    @model_validator(mode="after")
    def _no_nulls(self) -> RelativePatch:
        for name in self.model_fields_set - {"phone", "note"}:
            if getattr(self, name) is None:
                raise ValueError(f"{name} cannot be null")
        if "phone" in self.model_fields_set:
            self.phone = self.phone or None
        if "note" in self.model_fields_set:
            self.note = self.note or None
        return self


class RelativeOut(BaseModel):
    id: uuid.UUID
    recipient_id: uuid.UUID
    name: str
    relation: Relation
    phone: str | None
    is_emergency: bool
    note: str | None
    sort_order: int
    photo_urls: list[str] = Field(description="Подписанные ссылки, живут 1 ч (фото — задача 8.1)")
    avatar_url: str | None
    voice_url: str | None
    created_at: datetime
    updated_at: datetime


class DeviceRelativeOut(BaseModel):
    """Родной на телефоне пожилого: «Позвонить», SOS, «Кто это?»."""

    id: uuid.UUID
    name: str
    relation: Relation
    phone: str | None
    is_emergency: bool
    note: str | None
    avatar_url: str | None
    voice_url: str | None
