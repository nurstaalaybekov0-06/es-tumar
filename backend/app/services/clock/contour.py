"""Шаг A: контур циферблата (ТЗ 8.1.4)."""

from __future__ import annotations

import math

import numpy as np

from app.services.clock import config as cfg
from app.services.clock.geometry import angles_deg, bbox, fit_circle_kasa
from app.services.clock.types import Circle, ContourResult, Finding, Stroke, active


def fallback_circle(canvas_w: float, canvas_h: float) -> Circle:
    """Проход (а) при отсутствии контура: центр холста, R = 0.4 * min(w, h)."""
    r = max(math.ulp(0.0), cfg.FALLBACK_R_RATIO * min(canvas_w, canvas_h))
    return Circle(cx=canvas_w / 2.0, cy=canvas_h / 2.0, r=r)


def _missing(canvas_w: float, canvas_h: float) -> ContourResult:
    return ContourResult(
        score=0,
        circle=fallback_circle(canvas_w, canvas_h),
        fitted=False,
        findings=[Finding("CONTOUR_MISSING", "major")],
    )


def score_contour(strokes: list[Stroke], canvas_w: float, canvas_h: float) -> ContourResult:
    """Подгонка окружности по штрихам этапа `contour`, метрики и балл 0–2."""
    strokes = active(strokes, "contour")
    if not strokes:
        return _missing(canvas_w, canvas_h)

    raw = np.concatenate([s.pts for s in strokes])
    fit = fit_circle_kasa(raw)
    if fit is None:
        return _missing(canvas_w, canvas_h)
    cx, cy, r = fit

    dist = np.hypot(raw[:, 0] - cx, raw[:, 1] - cy)
    roundness_err = float(np.sqrt(np.mean(((dist - r) / r) ** 2)))
    sectors = np.floor(angles_deg(raw, cx, cy) * (cfg.CONTOUR_SECTORS / 360.0)).astype(int)
    coverage = np.unique(sectors).size / cfg.CONTOUR_SECTORS
    x_min, y_min, x_max, y_max = bbox(raw)
    w, h = x_max - x_min, y_max - y_min
    aspect = min(w, h) / max(w, h)
    closure_gap = None
    if len(strokes) == 1:
        closure_gap = math.dist(strokes[0].pts[0], strokes[0].pts[-1]) / r

    if (
        coverage >= cfg.CONTOUR_SCORE2_COVERAGE
        and roundness_err <= cfg.CONTOUR_SCORE2_ROUNDNESS
        and aspect >= cfg.CONTOUR_SCORE2_ASPECT
    ):
        score = 2
    elif coverage >= cfg.CONTOUR_SCORE1_COVERAGE and roundness_err <= cfg.CONTOUR_SCORE1_ROUNDNESS:
        score = 1
    else:
        score = 0

    findings: list[Finding] = []
    if score == 2:
        findings.append(Finding("CONTOUR_OK", "ok"))
    if coverage < cfg.CONTOUR_SCORE2_COVERAGE:
        findings.append(Finding("CONTOUR_NOT_CLOSED", "minor" if score == 1 else "major"))
    if roundness_err > cfg.CONTOUR_SCORE2_ROUNDNESS or aspect < cfg.CONTOUR_SCORE2_ASPECT:
        findings.append(Finding("CONTOUR_DISTORTED", "minor" if score == 1 else "major"))
    if r < cfg.CONTOUR_TOO_SMALL_RATIO * min(canvas_w, canvas_h):
        findings.append(Finding("CONTOUR_TOO_SMALL", "info"))

    return ContourResult(
        score=score,
        circle=Circle(cx=cx, cy=cy, r=r),
        fitted=True,
        coverage=coverage,
        roundness_err=roundness_err,
        aspect=aspect,
        closure_gap=closure_gap,
        findings=findings,
    )
