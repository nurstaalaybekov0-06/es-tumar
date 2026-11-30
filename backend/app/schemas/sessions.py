"""Сессии, результаты игр, тест часов с телефона (ТЗ 8.4, 8.5, 8.20, 8.22, 10.4, 10.6)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Literal

from pydantic import (
    AwareDatetime,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StrictBool,
    field_validator,
    model_validator,
)

from app.schemas.recipients import DatabaseText
from app.services.clock.types import ClockInput, DeviceInfo

Feeling = Literal["good", "so_so", "bad"]
NonNegInt = Annotated[int, Field(ge=0, le=10_000_000)]
Duration = Annotated[int, Field(ge=0, le=24 * 3600 * 1000)]
PAIR_COUNT = 6  # ТЗ 8.4.2


def _iso_timestamp(value: object) -> datetime:
    if isinstance(value, str):
        return datetime.fromisoformat(value)
    if isinstance(value, datetime):
        return value
    raise ValueError("expected an ISO timestamp with a timezone offset")


DeviceTimestamp = Annotated[AwareDatetime, BeforeValidator(_iso_timestamp)]
StepKey = Annotated[DatabaseText, Field(max_length=40)]


class SessionContext(BaseModel):
    """Самочувствие перед сессией (ТЗ 8.22)."""

    model_config = ConfigDict(extra="forbid")

    feeling: Feeling | None = None
    slept_well: StrictBool | None = None
    glasses: StrictBool | None = None
    hearing_aid: StrictBool | None = None


class SessionStart(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["screening", "daily"]
    context: SessionContext = SessionContext()
    assisted: StrictBool = False
    client_ts: DeviceTimestamp | None = None


class SessionStarted(BaseModel):
    session_id: uuid.UUID
    excluded_from_index: bool
    excluded_reason: Literal["unwell", "acute", "manual"] | None


class SessionFinish(BaseModel):
    model_config = ConfigDict(extra="forbid")

    steps: dict[StepKey, Literal["done", "skipped", "postponed"]] = Field(default_factory=dict, max_length=20)


# --- метрики игр (ТЗ 8.4, 8.2, 8.20) ---------------------------------------------------------------


class Metrics(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


class SequenceMetrics(Metrics):
    span: Annotated[int, Field(ge=0, le=9)]
    errors: NonNegInt
    mean_inter_tap_ms: Annotated[float, Field(gt=0, le=60_000)]
    duration_ms: Duration


class PairsMetrics(Metrics):
    moves: Annotated[int, Field(ge=PAIR_COUNT, le=1000)]
    efficiency: Annotated[float, Field(gt=0, le=1)]
    perseverative_errors: NonNegInt
    duration_ms: Duration

    @model_validator(mode="after")
    def _derive_efficiency(self) -> PairsMetrics:
        if self.perseverative_errors > self.moves - PAIR_COUNT:
            raise ValueError("perseverative_errors cannot exceed the number of failed moves")
        self.efficiency = PAIR_COUNT / self.moves
        return self


class TrailMetrics(Metrics):
    duration_ms: Duration
    errors: NonNegInt
    mean_inter_tap_ms: Annotated[float, Field(gt=0, le=60_000)]
    layout_id: Annotated[int, Field(ge=0, le=9)]


class RecallMetrics(Metrics):
    hits: Annotated[int, Field(ge=0, le=3)]
    duration_ms: Duration


class OrientationMetrics(Metrics):
    score: Annotated[int, Field(ge=0, le=5)]
    wrong: list[Literal["weekday", "month", "year", "season", "part_of_day"]] = Field(
        default_factory=list, max_length=5
    )
    answer_ms: list[Annotated[int, Field(ge=0, le=600_000)]] = Field(min_length=5, max_length=5)

    @model_validator(mode="after")
    def _score_matches(self) -> OrientationMetrics:
        if len(set(self.wrong)) != len(self.wrong):
            raise ValueError("wrong questions must be unique")
        if self.score != 5 - len(self.wrong):
            raise ValueError("score must equal 5 minus the number of wrong answers")
        return self


class GameAttempt(BaseModel):
    model_config = ConfigDict(extra="forbid")

    session_id: uuid.UUID | None = None
    started_at: DeviceTimestamp
    finished_at: DeviceTimestamp
    client_ts: DeviceTimestamp | None = None

    @model_validator(mode="after")
    def _check_interval(self) -> GameAttempt:
        if self.finished_at < self.started_at:
            raise ValueError("finished_at must not be earlier than started_at")
        return self


class SequenceAttempt(GameAttempt):
    game: Literal["sequence"]
    metrics: SequenceMetrics


class PairsAttempt(GameAttempt):
    game: Literal["pairs"]
    metrics: PairsMetrics


class TrailAttempt(GameAttempt):
    game: Literal["trail"]
    metrics: TrailMetrics


class RecallAttempt(GameAttempt):
    game: Literal["recall"]
    metrics: RecallMetrics


class OrientationAttempt(GameAttempt):
    game: Literal["orientation"]
    metrics: OrientationMetrics


GameResultIn = Annotated[
    SequenceAttempt | PairsAttempt | TrailAttempt | RecallAttempt | OrientationAttempt,
    Field(discriminator="game"),
]


class GameResultOut(BaseModel):
    id: uuid.UUID
    counts_for_index: bool
    local_day: str


class DeviceClockTestIn(ClockInput):
    """Тело 8.1.3 + `session_id` (ТЗ 10.6)."""

    session_id: uuid.UUID | None = None

    @field_validator("device")
    @classmethod
    def _device_info_for_storage(cls, device: DeviceInfo | None) -> DeviceInfo | None:
        if device is not None and any(
            "\x00" in value for value in (device.pointer_type or "", device.user_agent or "")
        ):
            raise ValueError("device metadata cannot contain a null character")
        return device


class SessionPatch(BaseModel):
    """Семья исключает сессию из нормы или возвращает её (ТЗ 8.6.2, 10.4)."""

    model_config = ConfigDict(extra="forbid")

    excluded_from_index: StrictBool
    excluded_reason: Literal["manual"] | None = None


class SessionOut(BaseModel):
    id: uuid.UUID
    kind: str
    started_at: datetime
    finished_at: datetime | None
    assisted: bool
    support_level: str
    context: dict[str, object]
    excluded_from_index: bool
    excluded_reason: str | None
