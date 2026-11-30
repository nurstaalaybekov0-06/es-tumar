"""Итоговая оценка теста часов: контур + цифры + стрелки + процесс + уровень (ТЗ 8.1.4–8.1.8)."""

from __future__ import annotations

import math
import statistics
from dataclasses import asdict
from typing import Literal

from app.i18n.findings import Lang, level_text, render_finding
from app.schemas.clock import (
    BBoxOut,
    ClockScoreResponse,
    Detected,
    DetectedCircle,
    DetectedHand,
    DetectedNumberOut,
    ExpectedPosition,
    FindingOut,
    ProcessOut,
    SubScore,
)
from app.services.clock import config as cfg
from app.services.clock.contour import score_contour
from app.services.clock.geometry import expected_angle
from app.services.clock.hands import HandsResult, score_hands
from app.services.clock.numbers import NumbersResult, score_numbers
from app.services.clock.process import compute_process, drawing_order
from app.services.clock.recognizer import DigitRecognizer
from app.services.clock.types import Circle, ClockInput, ContourResult, Finding, active, to_strokes

Level = Literal["ok", "attention", "concern"]


def level_for(total: int) -> Level:
    if total >= cfg.LEVEL_OK_MIN:
        return "ok"
    if total >= cfg.LEVEL_ATTENTION_MIN:
        return "attention"
    return "concern"


def education_limits_level(education_years: int | None, reads_writes: bool | None) -> bool:
    """Малое образование или неграмотность: уровень не показывается (ТЗ 8.1.8)."""
    return (
        education_years is not None and education_years < cfg.EDUCATION_MIN_YEARS
    ) or reads_writes is False


def _recentered(numbers: NumbersResult) -> Circle | None:
    """Проход (б) без контура: центр — медиана центроидов чисел, R — медиана расстояний / 0.82."""
    if len(numbers.numbers) < cfg.RECENTER_MIN_NUMBERS:
        return None
    cx = statistics.median(num.cx for num in numbers.numbers)
    cy = statistics.median(num.cy for num in numbers.numbers)
    dist = statistics.median(math.hypot(num.cx - cx, num.cy - cy) for num in numbers.numbers)
    if dist <= 0:
        return None
    return Circle(cx=cx, cy=cy, r=dist / cfg.NUMBERS_RING_R)


def _finding_out(f: Finding, lang: Lang) -> FindingOut:
    return FindingOut(
        code=f.code, severity=f.severity, params=f.params, text=render_finding(f.code, f.params, lang)
    )


def _detected(contour: ContourResult, circle: Circle, numbers: NumbersResult, hands: HandsResult) -> Detected:
    expected = []
    for n in range(1, 13):
        a = math.radians(expected_angle(n))
        expected.append(
            ExpectedPosition(
                n=n,
                x=round(circle.cx + cfg.NUMBERS_RING_R * circle.r * math.sin(a), 1),
                y=round(circle.cy - cfg.NUMBERS_RING_R * circle.r * math.cos(a), 1),
            )
        )
    return Detected(
        circle=DetectedCircle(
            cx=round(circle.cx, 1),
            cy=round(circle.cy, 1),
            r=round(circle.r, 1),
            coverage=round(contour.coverage, 3),
            roundness_err=round(contour.roundness_err, 3),
            fitted=contour.fitted,
        ),
        numbers=[
            DetectedNumberOut(
                n=num.n,
                cx=round(num.cx, 1),
                cy=round(num.cy, 1),
                bbox=tuple(round(v, 1) for v in num.bbox),  # type: ignore[arg-type]
                conf=round(num.conf, 3),
                angle_err=round(num.angle_err, 1),
                status="misplaced" if num.status == "misplaced" else "ok",
                decoded_with_context=num.decoded_with_context,
            )
            for num in numbers.numbers
        ],
        missing=numbers.missing,
        unrecognized=[
            BBoxOut(bbox=tuple(round(v, 1) for v in b))  # type: ignore[arg-type]
            for b in numbers.unrecognized + numbers.invalid + numbers.unreadable
        ],
        expected_positions=expected,
        hands=[
            DetectedHand(
                type=h.role,  # type: ignore[arg-type]
                x1=round(circle.cx, 1),
                y1=round(circle.cy, 1),
                x2=round(h.tip[0], 1),
                y2=round(h.tip[1], 1),
                angle=round(h.angle, 1),
                target=h.target,
                status=h.status if h.role != "extra" else None,  # type: ignore[arg-type]
                length_r=round(h.length_r, 3),
            )
            for h in hands.hands
        ],
    )


def score_clock(
    data: ClockInput,
    recognizer: DigitRecognizer,
    lang: Lang = "ru",
    education_years: int | None = None,
    reads_writes: bool | None = None,
) -> ClockScoreResponse:
    """Оценить рисунок: total = contour + numbers + hands (0–10), находки, процесс, «что увидел ИИ»."""
    strokes = to_strokes(data)
    w, h = data.canvas.width, data.canvas.height

    contour = score_contour(active(strokes, "contour"), w, h)
    circle = contour.circle
    numbers_strokes = active(strokes, "numbers")
    numbers, _ = score_numbers(numbers_strokes, circle, recognizer)
    if not contour.fitted:
        recentered = _recentered(numbers)
        if recentered is not None:
            circle = recentered
            numbers, _ = score_numbers(numbers_strokes, circle, recognizer)
    hands = score_hands(active(strokes, "hands"), circle, recognizer)
    digit_order = drawing_order(numbers, strokes, data.events, circle, recognizer)
    process = compute_process(data, strokes, circle.r, digit_order)

    total = contour.score + numbers.score + hands.score
    education_note: str | None = None
    if education_limits_level(education_years, reads_writes):
        level: Level | None = None
        text = level_text("education_low", lang)
    else:
        level = level_for(total)
        text = level_text(level, lang)
        if education_years is None:
            education_note = level_text("education_unknown", lang)

    findings = contour.findings + numbers.findings + hands.findings + process.findings
    process_out = asdict(process)
    process_out.pop("findings")
    version = getattr(recognizer, "version", "digits")
    return ClockScoreResponse(
        total=total,
        contour=SubScore(score=contour.score, max=2),
        numbers=SubScore(score=numbers.score, max=4),
        hands=SubScore(score=hands.score, max=4),
        level=level,
        level_text=text,
        education_note=education_note,
        findings=[_finding_out(f, lang) for f in findings],
        process=ProcessOut(**process_out),
        detected=_detected(contour, circle, numbers, hands),
        model_version=f"{cfg.MODEL_VERSION_RULES}+{version}",
    )
