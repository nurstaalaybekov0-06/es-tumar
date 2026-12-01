"""Напоминания и события (ТЗ 8.7.1, 8.7.5, 10.3)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StrictBool, model_validator
from pydantic.json_schema import SkipJsonSchema

from app.schemas.recipients import DatabaseText

ReminderKind = Literal["medication", "meal", "water", "gas", "custom"]
EventStatus = Literal["pending", "notified", "confirmed", "missed", "skipped"]
HHMM = r"^([01][0-9]|2[0-3]):[0-5][0-9]$"
MAX_TIMES = 12
MAX_DRUGS = 20


def _times(value: list[str]) -> list[str]:
    return sorted(set(value))


def _days(value: list[int]) -> list[int]:
    return sorted(set(value))


Clock = Annotated[str, Field(pattern=HHMM)]
Times = Annotated[list[Clock], Field(min_length=1, max_length=MAX_TIMES), AfterValidator(_times)]
Days = Annotated[
    list[Annotated[int, Field(strict=True, ge=1, le=7)]],
    Field(min_length=1, max_length=7),
    AfterValidator(_days),
]
Title = Annotated[DatabaseText, Field(min_length=1, max_length=80)]
DoseNote = Annotated[DatabaseText, Field(max_length=140)]
EscalateAfter = Annotated[int, Field(strict=True, ge=10, le=180)]


class Drug(BaseModel):
    """Препарат для отчёта врачу (ТЗ 8.7.1)."""

    model_config = ConfigDict(extra="forbid")
    name: Annotated[DatabaseText, Field(min_length=1, max_length=80)]
    dose: Annotated[DatabaseText, Field(max_length=40)] | None = None


Drugs = Annotated[list[Drug], Field(max_length=MAX_DRUGS)]


def check_drugs(kind: str, drugs: list[Drug] | list[dict]) -> None:
    if drugs and kind != "medication":
        raise ValueError("drugs are allowed only for medication reminders")


class ReminderCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: ReminderKind
    title: Title
    dose_note: DoseNote | None = None
    drugs: Drugs = Field(default_factory=list)
    times: Times
    days_of_week: Days = Field(default_factory=lambda: [1, 2, 3, 4, 5, 6, 7])
    # По умолчанию подтверждение нужно только для лекарств (ТЗ 8.7.1).
    requires_confirmation: StrictBool | None = None
    escalate_after_min: EscalateAfter = 30
    active: StrictBool = True

    @model_validator(mode="after")
    def _rules(self) -> ReminderCreate:
        check_drugs(self.kind, self.drugs)
        if self.requires_confirmation is None:
            self.requires_confirmation = self.kind == "medication"
        return self


class ReminderPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: ReminderKind | SkipJsonSchema[None] = None
    title: Title | SkipJsonSchema[None] = None
    dose_note: DoseNote | None = None
    drugs: Drugs | SkipJsonSchema[None] = None
    times: Times | SkipJsonSchema[None] = None
    days_of_week: Days | SkipJsonSchema[None] = None
    requires_confirmation: StrictBool | SkipJsonSchema[None] = None
    escalate_after_min: EscalateAfter | SkipJsonSchema[None] = None
    active: StrictBool | SkipJsonSchema[None] = None

    @model_validator(mode="after")
    def _no_nulls(self) -> ReminderPatch:
        for name in self.model_fields_set - {"dose_note"}:
            if getattr(self, name) is None:
                raise ValueError(f"{name} cannot be null")
        return self


class ReminderOut(BaseModel):
    id: uuid.UUID
    recipient_id: uuid.UUID
    kind: ReminderKind
    title: str
    dose_note: str | None
    drugs: list[Drug]
    times: list[str]
    days_of_week: list[int]
    requires_confirmation: bool
    escalate_after_min: int
    active: bool
    photo_url: str | None = Field(description="Подписанная ссылка, живёт 1 ч")
    voice_url: str | None = Field(description="Подписанная ссылка, живёт 1 ч")
    created_at: datetime
    updated_at: datetime


class ReminderEventOut(BaseModel):
    id: uuid.UUID
    reminder_id: uuid.UUID
    kind: ReminderKind
    title: str
    scheduled_for: datetime
    status: EventStatus
    notified_at: datetime | None
    snoozed_until: datetime | None
    confirmed_at: datetime | None
    confirmed_by: Literal["elder", "family"] | None
    escalated_at: datetime | None
    late: bool = Field(description="Отмечено после того, как семье ушло «не отмечено»")


class ReminderEventsOut(BaseModel):
    events: list[ReminderEventOut]
    adherence_7d: int | None = Field(description="% подтверждённых из событий с исходом; None — нет данных")
    adherence_30d: int | None
