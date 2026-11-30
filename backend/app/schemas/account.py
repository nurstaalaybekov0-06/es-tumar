"""Аккаунт семьи (ТЗ 10.2)."""

from __future__ import annotations

import uuid
from typing import Annotated, Literal, TypedDict

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

MAX_NAME_LENGTH = 120
Name = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_NAME_LENGTH, pattern=r"^[^\x00]+$"),
]
Phone = Annotated[
    str, StringConstraints(strip_whitespace=True, max_length=32, pattern=r"^([+() -]*[0-9][0-9+() -]*)?$")
]
Locale = Literal["ru", "ky"]


class MeOut(BaseModel):
    id: uuid.UUID
    full_name: str
    phone: str | None
    locale: Locale
    email: str | None
    telegram_linked: bool


class MePatch(TypedDict, total=False):
    __pydantic_config__ = ConfigDict(extra="forbid")

    full_name: Name
    phone: Annotated[Phone | None, Field(description="Пустая строка или null удаляет телефон")]
    locale: Locale
