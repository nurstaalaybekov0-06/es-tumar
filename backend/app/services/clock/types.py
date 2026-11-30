"""Типы теста часов: вход клиента (ТЗ 8.1.3) и промежуточные результаты оценки."""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Annotated, Any, Literal

import numpy as np
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

PhaseName = Literal["contour", "numbers", "hands"]
PHASES: tuple[PhaseName, ...] = ("contour", "numbers", "hands")

MAX_STROKES = 400
MAX_POINTS = 20_000
MAX_CANVAS_SIDE = 4096


class Canvas(BaseModel):
    model_config = ConfigDict(extra="forbid")

    width: Annotated[float, Field(gt=0, le=MAX_CANVAS_SIDE)]
    height: Annotated[float, Field(gt=0, le=MAX_CANVAS_SIDE)]
    dpr: Annotated[float, Field(gt=0, le=10)] = 1.0


class DeviceInfo(BaseModel):
    model_config = ConfigDict(extra="ignore")

    pointer_type: Annotated[str, Field(max_length=32)] | None = None
    user_agent: Annotated[str, Field(max_length=512)] | None = None


class PhaseTiming(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: PhaseName
    shown_at: Annotated[float, Field(ge=0)]
    done_at: Annotated[float, Field(ge=0)] | None = None


# Точка = [x, y, t, p]: логические px, t — мс от начала теста, p — давление (0.5, если нет).
Point = tuple[float, float, float, float]


class StrokeIn(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    phase: PhaseName
    undone: bool = False
    points: list[Point]
    # Служебная метка синтетических штрихов для LabelHintRecognizer (тесты и демо-данные).
    label: Annotated[str, Field(max_length=4)] | None = Field(default=None, alias="_label")

    @field_validator("points")
    @classmethod
    def _finite_points(cls, points: list[Point]) -> list[Point]:
        for x, y, t, p in points:
            if not all(math.isfinite(v) for v in (x, y, t, p)):
                raise ValueError("point coordinates must be finite numbers")
            if t < 0:
                raise ValueError("point time must be >= 0")
            if not 0 <= p <= 1:
                raise ValueError("pressure must be within [0, 1]")
        return points


class EventIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["undo", "clear"]
    phase: PhaseName
    t: Annotated[float, Field(ge=0)]


class ClockInput(BaseModel):
    """Тело запроса оценки рисунка (ТЗ 8.1.3). Лимиты: ≤ 400 штрихов, ≤ 20 000 точек."""

    model_config = ConfigDict(extra="forbid")

    canvas: Canvas
    device: DeviceInfo | None = None
    phases: Annotated[list[PhaseTiming], Field(max_length=3)]
    strokes: Annotated[list[StrokeIn], Field(max_length=MAX_STROKES)]
    events: Annotated[list[EventIn], Field(max_length=MAX_STROKES * 2)] = []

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
        if len(self.pts) < 2:
            return 0.0
        return float(np.linalg.norm(np.diff(self.pts, axis=0), axis=1).sum())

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
