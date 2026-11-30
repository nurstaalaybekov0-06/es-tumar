"""Задача 1.2: геометрия циферблата, контур (ТЗ 15.2 №11, №13), синтетика и LabelHintRecognizer."""

from __future__ import annotations

import math
from dataclasses import replace

import numpy as np
import pytest

from app.services.clock import config as cfg
from app.services.clock.contour import score_contour
from app.services.clock.geometry import (
    angle_deg,
    angle_diff,
    expected_angle,
    fit_circle_kasa,
    nearest_number,
    resample,
)
from app.services.clock.recognizer import LabelHintRecognizer
from app.services.clock.synthetic import ClockSpec, make_clock
from app.services.clock.types import ClockInput, ContourResult, Finding, Stroke, active, to_strokes


def codes(findings: list[Finding]) -> set[str]:
    return {f.code for f in findings}


def contour_of(data: ClockInput) -> ContourResult:
    strokes = to_strokes(data)
    return score_contour(active(strokes, "contour"), data.canvas.width, data.canvas.height)


def contour_stroke(points: list[tuple[float, float]]) -> Stroke:
    return Stroke(np.array(points, dtype=float).reshape(-1, 2), np.arange(len(points)), "contour", False, 0)


# --- геометрия ----------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("x", "y", "expected"),
    [(0, -1, 0.0), (1, 0, 90.0), (0, 1, 180.0), (-1, 0, 270.0), (1, -1, 45.0)],
)
def test_angle_convention_screen_coords(x: float, y: float, expected: float) -> None:
    # Верх → 0°, право → 90°, низ → 180°, лево → 270° (y вниз).
    assert angle_deg(x, y, 0.0, 0.0) == pytest.approx(expected)


def test_expected_angles() -> None:
    assert expected_angle(12) == 0
    assert expected_angle(3) == 90
    assert expected_angle(6) == 180
    assert expected_angle(11) == 330


@pytest.mark.parametrize(
    ("a", "b", "expected"),
    [(10, 350, 20), (350, 10, -20), (180, 0, -180), (0, 180, -180), (90, 90, 0), (359, 1, -2)],
)
def test_angle_diff_range(a: float, b: float, expected: float) -> None:
    d = angle_diff(a, b)
    assert d == pytest.approx(expected)
    assert -180 <= d < 180


@pytest.mark.parametrize(
    ("theta", "n"), [(0, 12), (14, 12), (16, 1), (90, 3), (345, 12), (344, 11), (330, 11)]
)
def test_nearest_number(theta: float, n: int) -> None:
    assert nearest_number(theta) == n


def test_kasa_fit_recovers_circle_and_partial_arc() -> None:
    a = np.linspace(0, 1.5 * math.pi, 80)
    pts = np.column_stack([100 + 50 * np.sin(a), 120 - 50 * np.cos(a)])
    fit = fit_circle_kasa(pts)
    assert fit is not None
    cx, cy, r = fit
    assert (cx, cy, r) == pytest.approx((100, 120, 50), abs=1e-6)
    assert fit_circle_kasa(pts[:2]) is None
    assert fit_circle_kasa(np.column_stack([np.arange(10.0), np.arange(10.0)])) is None  # прямая


@pytest.mark.parametrize(("center", "r"), [((20_000.0, -30_000.0), 1e-5), ((0.0, 0.0), 1e-200)])
def test_kasa_fit_with_small_radius(center: tuple[float, float], r: float) -> None:
    unit_circle = np.array([(0, 1), (1, 0), (0, -1), (-1, 0)])
    fit = fit_circle_kasa(center + r * unit_circle)
    assert fit is not None
    assert fit[:2] == pytest.approx(center, abs=r * 1e-5)
    assert fit[2] / r == pytest.approx(1.0, rel=1e-6)


def test_resample_keeps_ends_and_step() -> None:
    pts = np.array([[0.0, 0.0], [10.0, 0.0]])
    out = resample(pts, 1.0)
    assert len(out) == 11
    assert out[0] == pytest.approx([0, 0]) and out[-1] == pytest.approx([10, 0])


def test_resample_limits_output_for_small_step() -> None:
    pts = np.array([[0.0, 0.0], [10.0, 0.0]])
    out = resample(pts, 0.001)
    assert len(out) == cfg.MAX_RESAMPLED_POINTS
    assert out[[0, -1]] == pytest.approx(pts)


def test_resample_keeps_geometry_with_repeated_points() -> None:
    pts = np.array([[0.0, 0.0], [0.0, 0.0], [2.0, 0.0], [2.0, 0.0]])
    out = resample(pts, 0.5)
    assert out[:, 0] == pytest.approx([0, 0.5, 1, 1.5, 2])
    assert resample(pts[:2], 0.5) == pytest.approx(pts[:1])
    assert resample(pts[:0], 0.5).shape == (0, 2)


# --- контур -------------------------------------------------------------------------------------


def test_perfect_contour_scores_2() -> None:
    res = contour_of(make_clock())
    assert res.score == 2
    assert codes(res.findings) == {"CONTOUR_OK"}
    assert res.coverage >= 0.97
    assert res.circle.r == pytest.approx(140, rel=0.02)


def test_case11_open_arc_scores_1() -> None:
    res = contour_of(make_clock(contour="arc", arc_deg=270))
    assert res.score == 1
    assert "CONTOUR_NOT_CLOSED" in codes(res.findings)
    # ≈75% (ТЗ 15.2 №11): с запасом от порогов 0.60 и 0.94; края дуги и джиттер дают ±1–2 сектора.
    assert 0.70 <= res.coverage <= 0.84


def test_case13_ellipse_scores_1() -> None:
    res = contour_of(make_clock(contour="ellipse", ellipse_aspect=0.7))
    assert res.score == 1
    assert "CONTOUR_DISTORTED" in codes(res.findings)
    assert res.aspect == pytest.approx(0.7, abs=0.03)


def test_missing_contour_scores_0_with_fallback_center() -> None:
    data = make_clock(contour="none")
    res = contour_of(data)
    assert res.score == 0
    assert codes(res.findings) == {"CONTOUR_MISSING"}
    assert not res.fitted
    assert (res.circle.cx, res.circle.cy) == pytest.approx((180, 180))
    assert res.circle.r == pytest.approx(0.4 * 360)


def test_tiny_arc_scores_0() -> None:
    res = contour_of(make_clock(contour="arc", arc_deg=150))
    assert res.score == 0
    assert "CONTOUR_NOT_CLOSED" in codes(res.findings)


def test_too_small_contour_is_informative_only() -> None:
    res = contour_of(make_clock(radius=40))
    assert res.score == 2
    assert "CONTOUR_TOO_SMALL" in codes(res.findings)
    assert next(f for f in res.findings if f.code == "CONTOUR_TOO_SMALL").severity == "info"


def test_sparse_points_cover_only_recorded_sectors() -> None:
    stroke = contour_stroke([(100, 60), (140, 100), (100, 140), (60, 100)])
    res = score_contour([stroke], 200, 200)
    assert res.fitted
    assert (res.circle.cx, res.circle.cy, res.circle.r) == pytest.approx((100, 100, 40))
    assert res.score == 0
    assert codes(res.findings) == {"CONTOUR_NOT_CLOSED"}
    assert res.coverage == 4 / 36
    assert res.aspect == 1.0
    assert res.roundness_err == pytest.approx(0.0)
    assert res.closure_gap == pytest.approx(math.sqrt(2))


def test_combines_points_from_eligible_strokes_only() -> None:
    a = contour_stroke([(100, 60)])
    b = contour_stroke([(140, 100), (100, 140)])
    other = replace(b, phase="hands")
    undone = replace(contour_stroke([(50, 50), (60, 30)]), undone=True)
    res = score_contour([other, a, undone, b], 200, 200)
    assert res.fitted
    assert (res.circle.cx, res.circle.cy, res.circle.r) == pytest.approx((100, 100, 40))
    assert res.coverage == 3 / 36
    assert res.closure_gap is None


@pytest.mark.parametrize(
    "points",
    [[], [(1, 2)], [(1, 2)] * 10, [(1, 1), (2, 2), (3, 3), (4, 4), (5, 5)]],
)
def test_degenerate_strokes_use_rectangular_canvas_fallback(points: list[tuple[float, float]]) -> None:
    res = score_contour([contour_stroke(points)], 480, 300)
    assert not res.fitted
    assert res.score == 0
    assert codes(res.findings) == {"CONTOUR_MISSING"}
    assert (res.circle.cx, res.circle.cy, res.circle.r) == pytest.approx((240, 150, 120))


def test_undone_contour_strokes_are_ignored() -> None:
    data = make_clock()
    payload = data.model_dump(by_alias=True)
    for s in payload["strokes"]:
        if s["phase"] == "contour":
            s["undone"] = True
    res = contour_of(ClockInput.model_validate(payload))
    assert res.score == 0 and "CONTOUR_MISSING" in codes(res.findings)


@pytest.mark.parametrize("seed", range(10))
def test_contour_score_stable_under_jitter(seed: int) -> None:
    assert contour_of(make_clock(seed=seed)).score == 2
    assert contour_of(make_clock(seed=seed, contour="arc", arc_deg=270)).score == 1
    assert contour_of(make_clock(seed=seed, contour="ellipse")).score == 1


@pytest.mark.parametrize("scale", [0.5, 2.0])
def test_contour_scale_invariant(scale: float) -> None:
    assert contour_of(make_clock(scale=scale)).score == 2
    assert contour_of(make_clock(scale=scale, contour="arc")).score == 1


# --- синтетика и распознаватель ----------------------------------------------------------------


def test_synthetic_is_deterministic_and_valid() -> None:
    a = make_clock(ClockSpec(seed=7))
    b = make_clock(ClockSpec(seed=7))
    assert a.model_dump() == b.model_dump()
    assert [p.name for p in a.phases] == ["contour", "numbers", "hands"]
    assert all(p.done_at is not None and p.done_at > p.shown_at for p in a.phases)
    times = [pt[2] for s in a.strokes for pt in s.points]
    assert times == sorted(times)
    number_labels = {s.label for s in a.strokes if s.phase == "numbers"}
    assert number_labels == set("0123456789")


def test_synthetic_respects_limits() -> None:
    data = make_clock(undo_strokes=3, duplicates=(12,))
    assert len(data.strokes) <= 400
    assert sum(len(s.points) for s in data.strokes) <= 20_000
    assert sum(1 for s in data.strokes if s.undone) == 3
    assert [e.type for e in data.events] == ["undo", "undo", "undo"]


def test_label_hint_recognizer() -> None:
    strokes = to_strokes(make_clock())
    by_label = {}
    for s in strokes:
        if s.label is not None:
            by_label.setdefault(s.label, s)
    rec = LabelHintRecognizer()
    probs = rec.predict([[by_label["7"]], [by_label["1"], by_label["2"]], [strokes[0]]])
    assert int(np.argmax(probs[0])) == 7 and probs[0][7] == pytest.approx(0.99)
    assert probs[1].max() == pytest.approx(0.1)  # разные метки — неуверенно
    assert probs[2].max() == pytest.approx(0.1)  # штрих без метки
    assert all(p.sum() == pytest.approx(1.0) for p in probs)


def test_label_hint_recognizer_handles_empty_and_invalid_glyphs() -> None:
    numeric = next(s for s in to_strokes(make_clock()) if s.label == "1")
    glyphs = [[], [replace(numeric, label="²")], [replace(numeric, label="")]]
    assert all(p == pytest.approx(np.full(10, 0.1)) for p in LabelHintRecognizer().predict(glyphs))
