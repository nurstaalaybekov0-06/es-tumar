"""Шаг A: контур циферблата (ТЗ 8.1.4)."""

from __future__ import annotations

import numpy as np

from app.services.clock import config as cfg
from app.services.clock.geometry import angles_deg, fit_circle_kasa, resample
from app.services.clock.types import Circle, ContourResult, Finding, Stroke


def fallback_circle(canvas_w: float, canvas_h: float) -> Circle:
    """Проход (а) при отсутствии контура: центр холста, R = 0.4 * min(w, h)."""
    return Circle(cx=canvas_w / 2.0, cy=canvas_h / 2.0, r=cfg.FALLBACK_R_RATIO * min(canvas_w, canvas_h))


def _missing(canvas_w: float, canvas_h: float) -> ContourResult:
    return ContourResult(
        score=0,
        circle=fallback_circle(canvas_w, canvas_h),
        fitted=False,
        findings=[Finding("CONTOUR_MISSING", "major")],
    )


def score_contour(strokes: list[Stroke], canvas_w: float, canvas_h: float) -> ContourResult:
    """Подгонка окружности по штрихам этапа `contour`, метрики и балл 0–2."""
    strokes = [s for s in strokes if len(s.pts) >= 2]
    if not strokes:
        return _missing(canvas_w, canvas_h)

    raw = np.concatenate([s.pts for s in strokes])
    if len(raw) < cfg.CONTOUR_MIN_POINTS:
        return _missing(canvas_w, canvas_h)
    fit = fit_circle_kasa(raw)
    if fit is None:
        return _missing(canvas_w, canvas_h)
    cx, cy, r = fit

    # Покрытие считаем по переразбитым штрихам: при быстром рисовании точки идут редко.
    dense = np.concatenate([resample(s.pts, cfg.CONTOUR_RESAMPLE_STEP_R * r) for s in strokes])
    dist = np.hypot(raw[:, 0] - cx, raw[:, 1] - cy)
    roundness_err = float(np.sqrt(np.mean((dist - r) ** 2)) / r)
    sectors = np.floor(angles_deg(dense, cx, cy) / (360.0 / cfg.CONTOUR_SECTORS)).astype(int)
    coverage = len(np.unique(np.clip(sectors, 0, cfg.CONTOUR_SECTORS - 1))) / cfg.CONTOUR_SECTORS
    w = float(raw[:, 0].max() - raw[:, 0].min())
    h = float(raw[:, 1].max() - raw[:, 1].min())
    aspect = min(w, h) / max(w, h) if max(w, h) > 0 else 0.0
    closure_gap = None
    if len(strokes) == 1:
        closure_gap = float(np.linalg.norm(strokes[0].pts[0] - strokes[0].pts[-1]) / r)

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
