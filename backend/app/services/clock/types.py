"""Типы теста часов: вход клиента (ТЗ 8.1.3) и промежуточные результаты оценки."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from itertools import pairwise
from typing import Annotated, Any, Literal

import numpy as np
from pydantic import (
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StrictBool,
    field_validator,
    model_validator,
)

from app.services.clock import config as cfg
from app.services.clock.config import MAX_CANVAS_SIDE, MAX_POINTS, MAX_STROKES
from app.services.clock.geometry import path_length

PhaseName = Literal["contour", "numbers", "hands"]
PHASES: tuple[PhaseName, ...] = ("contour", "numbers", "hands")

Coordinate = Annotated[
    float, Field(strict=True, ge=-cfg.MAX_COORDINATE_MAGNITUDE, le=cfg.MAX_COORDINATE_MAGNITUDE)
]
TimingMillis = Annotated[float, Field(strict=True, ge=0, le=cfg.MAX_TIME_MS)]


class Canvas(BaseModel):
    model_config = ConfigDict(extra="forbid")

    width: Annotated[float, Field(strict=True, gt=0, le=MAX_CANVAS_SIDE)]
    height: Annotated[float, Field(strict=True, gt=0, le=MAX_CANVAS_SIDE)]
    dpr: Annotated[float, Field(strict=True, gt=0, le=cfg.MAX_DEVICE_PIXEL_RATIO)] = 1.0


class DeviceInfo(BaseModel):
    model_config = ConfigDict(extra="ignore")

    pointer_type: Annotated[str, Field(max_length=32)] | None = None
    user_agent: Annotated[str, Field(max_length=512)] | None = None


class PhaseTiming(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: PhaseName
    shown_at: TimingMillis
    done_at: TimingMillis | None = None

    @model_validator(mode="after")
    def _check_interval(self) -> PhaseTiming:
        if self.done_at is not None and self.done_at < self.shown_at:
            raise ValueError("done_at must be >= shown_at")
        return self


def _normalize_point_time(value: object) -> object:
    # Старые фикстуры могли сериализовать целые миллисекунды как 812.0.
    if isinstance(value, float) and 0 <= value <= cfg.MAX_TIME_MS and value.is_integer():
        return int(value)
    return value


# Точка = [x, y, t, p]: логические px, t — мс от начала теста, p — давление (0.5, если нет).
Point = tuple[
    Coordinate,
    Coordinate,
    Annotated[int, Field(strict=True, ge=0, le=cfg.MAX_TIME_MS), BeforeValidator(_normalize_point_time)],
    Annotated[float, Field(strict=True, ge=0, le=1)],
]


class StrokeIn(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    phase: PhaseName
    undone: StrictBool = False
    points: Annotated[list[Point], Field(max_length=MAX_POINTS)]
    # Служебная метка синтетических штрихов для LabelHintRecognizer (тесты и демо-данные).
    label: Annotated[str, Field(min_length=1, max_length=1, pattern=r"^[0-9]$")] | None = Field(
        default=None, alias="_label"
    )

    @field_validator("points")
    @classmethod
    def _check_point_times(cls, points: list[Point]) -> list[Point]:
        if any(first[2] > second[2] for first, second in pairwise(points)):
            raise ValueError("point times must be non-decreasing")
        return points


class EventIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["undo", "clear"]
    phase: PhaseName
    t: TimingMillis


class ClockInput(BaseModel):
    """Тело запроса оценки рисунка (ТЗ 8.1.3). Лимиты: ≤ 400 штрихов, ≤ 20 000 точек."""

    model_config = ConfigDict(extra="forbid")

    canvas: Canvas
    device: DeviceInfo | None = None
    phases: Annotated[list[PhaseTiming], Field(max_length=3)]
    strokes: Annotated[list[StrokeIn], Field(max_length=MAX_STROKES)]
    events: Annotated[list[EventIn], Field(max_length=cfg.MAX_EVENTS)] = Field(default_factory=list)

    @model_validator(mode="before")
    @classmethod
    def _check_raw_limits(cls, data: object) -> object:
        # Проверяем размеры массивов JSON до поэлементной валидации и выделения памяти под точки.
        if not isinstance(data, Mapping) or not isinstance(strokes := data.get("strokes"), (list, tuple)):
            return data
        if len(strokes) > MAX_STROKES:
            raise ValueError(f"too many strokes: {len(strokes)} > {MAX_STROKES}")
        total = 0
        for stroke in strokes:
            if isinstance(stroke, StrokeIn):
                points = stroke.points
            elif isinstance(stroke, Mapping):
                points = stroke.get("points")
            else:
                continue
            if isinstance(points, (list, tuple)):
                total += len(points)
                if total > MAX_POINTS:
                    raise ValueError(f"too many points: {total} > {MAX_POINTS}")
        return data

    @model_validator(mode="after")
    def _check_limits(self) -> ClockInput:
        total = sum(len(s.points) for s in self.strokes)
        if total > MAX_POINTS:
            raise ValueError(f"too many points: {total} > {MAX_POINTS}")
        names = [p.name for p in self.phases]
        if len(set(names)) != len(names):
            raise ValueError("phase names must be unique")
        return self


@dataclass(frozen=True)
class Stroke:
    """Штрих для вычислений: точки (N, 2), времена (N,), этап, порядок рисования."""

    pts: np.ndarray
    t: np.ndarray
    phase: PhaseName
    undone: bool
    order: int
    label: str | None = None

    @property
    def length(self) -> float:
        return path_length(self.pts)

    @property
    def start_t(self) -> float:
        return float(self.t[0]) if len(self.t) else 0.0

    @property
    def end_t(self) -> float:
        return float(self.t[-1]) if len(self.t) else 0.0


def to_strokes(data: ClockInput) -> list[Stroke]:
    strokes: list[Stroke] = []
    for order, s in enumerate(data.strokes):
        arr = np.asarray(s.points, dtype=float).reshape(-1, 4) if s.points else np.zeros((0, 4))
        strokes.append(
            Stroke(pts=arr[:, :2], t=arr[:, 2], phase=s.phase, undone=s.undone, order=order, label=s.label)
        )
    return strokes


def active(strokes: list[Stroke], phase: PhaseName) -> list[Stroke]:
    """Штрихи этапа, которые участвуют в оценке (отменённые — только в метриках процесса)."""
    return [s for s in strokes if s.phase == phase and not s.undone and len(s.pts) > 0]


@dataclass
class Finding:
    code: str
    severity: Literal["ok", "info", "minor", "major"]
    params: dict[str, Any] = field(default_factory=dict)


@dataclass
class Circle:
    cx: float
    cy: float
    r: float


@dataclass
class ContourResult:
    score: int
    circle: Circle
    fitted: bool  # False — контура нет, центр и R оценены
    coverage: float = 0.0
    roundness_err: float = 0.0
    aspect: float = 0.0
    closure_gap: float | None = None
    findings: list[Finding] = field(default_factory=list)
