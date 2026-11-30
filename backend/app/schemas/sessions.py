"""Сессии, результаты игр, тест часов с телефона (ТЗ 8.4, 8.5, 8.20, 8.22, 10.4, 10.6)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.services.clock.types import ClockInput

Feeling = Literal["good", "so_so", "bad"]
NonNegInt = Annotated[int, Field(ge=0, le=10_000_000)]
Duration = Annotated[int, Field(ge=0, le=24 * 3600 * 1000)]


class SessionContext(BaseModel):
    """Самочувствие перед сессией (ТЗ 8.22)."""

    model_config = ConfigDict(extra="forbid")

    feeling: Feeling | None = None
    slept_well: bool | None = None
    glasses: bool | None = None
    hearing_aid: bool | None = None


class SessionStart(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["screening", "daily"]
    context: SessionContext = SessionContext()
    assisted: bool = False
    client_ts: datetime | None = None


class SessionStarted(BaseModel):
    session_id: uuid.UUID
    excluded_from_index: bool
    excluded_reason: Literal["unwell", "acute", "manual"] | None


class SessionFinish(BaseModel):
    model_config = ConfigDict(extra="forbid")

    steps: dict[Annotated[str, Field(max_length=40)], Literal["done", "skipped", "postponed"]] = Field(
        default_factory=dict, max_length=20
    )


# --- метрики игр (ТЗ 8.4, 8.2, 8.20) ---------------------------------------------------------------


class SequenceMetrics(BaseModel):
    model_config = ConfigDict(extra="forbid")

    span: Annotated[int, Field(ge=0, le=9)]
    errors: NonNegInt
    mean_inter_tap_ms: Annotated[float, Field(gt=0, le=60_000)]
    duration_ms: Duration


class PairsMetrics(BaseModel):
    model_config = ConfigDict(extra="forbid")

    moves: Annotated[int, Field(ge=6, le=1000)]
    efficiency: Annotated[float, Field(gt=0, le=1)]
    perseverative_errors: NonNegInt
    duration_ms: Duration


class TrailMetrics(BaseModel):
    model_config = ConfigDict(extra="forbid")

    duration_ms: Duration
    errors: NonNegInt
    mean_inter_tap_ms: Annotated[float, Field(gt=0, le=60_000)]
    layout_id: Annotated[int, Field(ge=0, le=9)]


class RecallMetrics(BaseModel):
    model_config = ConfigDict(extra="forbid")

    hits: Annotated[int, Field(ge=0, le=3)]
    duration_ms: Duration


class OrientationMetrics(BaseModel):
    model_config = ConfigDict(extra="forbid")

    score: Annotated[int, Field(ge=0, le=5)]
    wrong: list[Literal["weekday", "month", "year", "season", "part_of_day"]] = Field(
        default_factory=list, max_length=5
    )
    answer_ms: list[Annotated[int, Field(ge=0, le=600_000)]] = Field(default_factory=list, max_length=5)

    @model_validator(mode="after")
    def _score_matches(self) -> OrientationMetrics:
        if self.score != 5 - len(self.wrong):
            raise ValueError("score must equal 5 minus the number of wrong answers")
        return self


GAME_METRICS: dict[str, type[BaseModel]] = {
    "sequence": SequenceMetrics,
    "pairs": PairsMetrics,
    "trail": TrailMetrics,
    "recall": RecallMetrics,
    "orientation": OrientationMetrics,
}


class GameResultIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    game: Literal["sequence", "pairs", "trail", "recall", "orientation"]
    session_id: uuid.UUID | None = None
    started_at: datetime
    finished_at: datetime
    metrics: dict[str, object]
    client_ts: datetime | None = None

    @model_validator(mode="after")
    def _check(self) -> GameResultIn:
        if self.finished_at < self.started_at:
            raise ValueError("finished_at must not be earlier than started_at")
        self.metrics = GAME_METRICS[self.game].model_validate(self.metrics).model_dump()
        return self


class GameResultOut(BaseModel):
    id: uuid.UUID
    counts_for_index: bool
    local_day: str


class DeviceClockTestIn(ClockInput):
    """Тело 8.1.3 + `session_id` (ТЗ 10.6)."""

    session_id: uuid.UUID | None = None


class SessionPatch(BaseModel):
    """Семья исключает сессию из нормы или возвращает её (ТЗ 8.6.2, 10.4)."""

    model_config = ConfigDict(extra="forbid")

    excluded_from_index: bool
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
