"""Аккаунт семьи (ТЗ 10.2)."""

from __future__ import annotations

import uuid
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Phone = Annotated[str, StringConstraints(strip_whitespace=True, max_length=32, pattern=r"^[0-9+()\-\s]*$")]


class MeOut(BaseModel):
    id: uuid.UUID
    full_name: str
    phone: str | None
    locale: Literal["ru", "ky"]
    email: str | None
    telegram_linked: bool


class MePatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    full_name: Name | None = None
    phone: Phone | None = Field(default=None, description="Пустая строка удаляет телефон")
    locale: Literal["ru", "ky"] | None = None
