"""Задача 1.2: геометрия циферблата, контур (ТЗ 15.2 №11, №13), синтетика и LabelHintRecognizer."""

from __future__ import annotations

import math

import numpy as np
import pytest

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
from app.services.clock.types import ClockInput, active, to_strokes


def codes(findings) -> set[str]:
    return {f.code for f in findings}


def contour_of(data: ClockInput):
    strokes = to_strokes(data)
    return score_contour(active(strokes, "contour"), data.canvas.width, data.canvas.height)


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


def test_resample_keeps_ends_and_step() -> None:
    pts = np.array([[0.0, 0.0], [10.0, 0.0]])
    out = resample(pts, 1.0)
    assert len(out) == 11
    assert out[0] == pytest.approx([0, 0]) and out[-1] == pytest.approx([10, 0])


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
