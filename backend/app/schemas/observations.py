"""Наблюдения семьи: опросники и дневник (ТЗ 8.15, 10.3)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, model_validator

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
    knows_10_years: bool | None = None
    answers: dict[IqcodeKey, IqcodeAnswer]

    @model_validator(mode="after")
    def _complete(self) -> IqcodeIn:
        if self.knows_10_years is not True:
            raise ValueError("knows_10_years must be true for iqcode16")
        if set(self.answers) != set(config.IQCODE_ITEMS):
            raise ValueError("all 16 items are required (use 'dk' for «не знаю»)")
        return self


class IadlIn(BaseModel):
    """Повседневные дела: 8 областей, по одному ответу на каждую."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["iadl8"]
    knows_10_years: bool | None = None  # не требуется; поле общее для формы
    answers: dict[IadlArea, IadlAnswer]

    @model_validator(mode="after")
    def _complete(self) -> IadlIn:
        if set(self.answers) != set(config.IADL_AREAS):
            raise ValueError("all 8 areas are required")
        return self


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


NoteText = Annotated[DatabaseText, StringConstraints(strip_whitespace=True, max_length=500)]


class JournalIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: JournalKind
    occurred_at: AwareDatetime | None = None  # по умолчанию — сейчас
    note: NoteText | None = None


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
