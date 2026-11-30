"""Ответ оценки теста часов (ТЗ 8.1.7)."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel


class SubScore(BaseModel):
    score: int
    max: int


class FindingOut(BaseModel):
    code: str
    severity: Literal["ok", "info", "minor", "major"]
    params: dict[str, Any]
    text: str


class ProcessOut(BaseModel):
    total_time_s: float | None
    contour_time_s: float | None
    numbers_time_s: float | None
    hands_time_s: float | None
    latency_contour_s: float | None
    latency_numbers_s: float | None
    latency_hands_s: float | None
    ink_time_s: float
    think_time_s: float
    think_ratio: float | None
    long_pauses: int
    undo_count: int
    clear_count: int
    stroke_count: int
    anchoring: bool
    digit_order: list[int]
    mean_speed: float | None


class DetectedCircle(BaseModel):
    cx: float
    cy: float
    r: float
    coverage: float
    roundness_err: float
    fitted: bool  # false — контура нет, центр и радиус оценены по числам


class DetectedNumberOut(BaseModel):
    n: int
    cx: float
    cy: float
    bbox: tuple[float, float, float, float]
    conf: float
    angle_err: float
    status: Literal["ok", "misplaced"]
    decoded_with_context: bool


class BBoxOut(BaseModel):
    bbox: tuple[float, float, float, float]


class ExpectedPosition(BaseModel):
    n: int
    x: float
    y: float


class DetectedHand(BaseModel):
    type: Literal["hour", "minute", "extra"]
    x1: float
    y1: float
    x2: float
    y2: float
    angle: float
    target: float | None
    status: Literal["ok", "minor", "gross"] | None
    length_r: float


class Detected(BaseModel):
    circle: DetectedCircle
    numbers: list[DetectedNumberOut]
    missing: list[int]
    unrecognized: list[BBoxOut]
    expected_positions: list[ExpectedPosition]
    hands: list[DetectedHand]


class ClockScoreResponse(BaseModel):
    total: int
    max: int = 10
    contour: SubScore
    numbers: SubScore
    hands: SubScore
    level: Literal["ok", "attention", "concern"] | None
    level_text: str
    education_note: str | None = None
    findings: list[FindingOut]
    process: ProcessOut
    detected: Detected
    model_version: str
