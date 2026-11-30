"""Наблюдения семьи: опросники и дневник (ТЗ 8.15, 10.3)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StrictBool, field_validator

from app.models.enums import JOURNAL_KINDS
from app.schemas.recipients import DatabaseText
from app.services.observations import config

IqcodeKey = Literal[config.IQCODE_ITEMS]  # type: ignore[valid-type]
IqcodeAnswer = Annotated[int, Field(strict=True, ge=1, le=5)] | Literal["dk"]
IadlArea = Literal[config.IADL_AREAS]  # type: ignore[valid-type]
IadlAnswer = Literal[config.IADL_ANSWERS]  # type: ignore[valid-type]
JournalKind = Literal[JOURNAL_KINDS]  # type: ignore[valid-type]
QuestionnaireKind = Literal["iqcode16", "iadl8", "gds15"]


class IqcodeIn(BaseModel):
    """Short IQCODE: 16 пунктов, ответ 1–5 или «dk» («не знаю»).

    Заполняет только тот, кто знает человека больше 10 лет (ТЗ 8.15.1).
    """

    model_config = ConfigDict(extra="forbid")

    kind: Literal["iqcode16"]
    knows_10_years: Literal[True]
    answers: Annotated[
        dict[IqcodeKey, IqcodeAnswer],
        Field(min_length=len(config.IQCODE_ITEMS), max_length=len(config.IQCODE_ITEMS)),
    ]

    @field_validator("knows_10_years", mode="before")
    @classmethod
    def _explicit_confirmation(cls, value: object) -> object:
        if value is not True:
            raise ValueError("knows_10_years must be true for iqcode16")
        return value


class IadlIn(BaseModel):
    """Повседневные дела: 8 областей, по одному ответу на каждую."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["iadl8"]
    knows_10_years: StrictBool | None = None  # не требуется; поле общее для формы
    answers: Annotated[
        dict[IadlArea, IadlAnswer],
        Field(min_length=len(config.IADL_AREAS), max_length=len(config.IADL_AREAS)),
    ]


QuestionnaireIn = Annotated[IqcodeIn | IadlIn, Field(discriminator="kind")]


class QuestionnaireOut(BaseModel):
    id: uuid.UUID
    kind: QuestionnaireKind
    respondent: Literal["family", "elder"]
    answered_by: uuid.UUID | None
    answered_by_name: str | None
    score: float | None  # iqcode: среднее 1–5; iadl: independent_count
    valid: bool
    flags: list[str]
    created_at: datetime


class QuestionnaireItem(BaseModel):
    key: str
    text: str
    answer: int | str


class QuestionnaireDetail(QuestionnaireOut):
    items: list[QuestionnaireItem]
    summary: str  # итог словами (8.15.1: без «диагнозов»)
    notes: list[str]  # «изменения нарастают», потерянные области
    worse: list[str]  # IQCODE: пункты с ответом 4–5 — «Что стало хуже»


class JournalIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: JournalKind
    occurred_at: AwareDatetime | None = None  # по умолчанию — сейчас
    note: Annotated[DatabaseText, Field(max_length=500)] | None = None

    @field_validator("occurred_at", mode="before")
    @classmethod
    def _iso_datetime(cls, value: object) -> str | datetime | None:
        # AwareDatetime also parses strings containing Unix timestamps. Require the YYYY- prefix.
        if isinstance(value, str) and value[4:5] == "-":
            return value
        if value is None or isinstance(value, datetime):
            return value
        raise ValueError("occurred_at must be an ISO 8601 date-time")

    @field_validator("note", mode="before")
    @classmethod
    def _trim_note(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value


class JournalEntryOut(BaseModel):
    id: uuid.UUID
    kind: JournalKind
    group: str | None  # memory / safety / daily / mood / discuss_urgently / acute
    occurred_at: datetime
    note: str | None
    author: uuid.UUID
    author_name: str | None
    created_at: datetime
    can_delete: bool  # автор или владелец круга


class JournalPage(BaseModel):
    items: list[JournalEntryOut]
    counts_30d: dict[str, int]  # по всем типам, включая нули
    next_before: str | None  # курсор следующей страницы для `before`
