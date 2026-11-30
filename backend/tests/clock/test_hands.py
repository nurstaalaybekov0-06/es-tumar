"""Задача 1.4: стрелки (ТЗ 8.1.4, шаг C; ТЗ 15.2 №3–7, 14, 15, 19, 22)."""

from __future__ import annotations

import math

import numpy as np
import pytest

from app.services.clock import config as cfg
from app.services.clock.contour import score_contour
from app.services.clock.hands import Hand, HandsResult, assign, merge_duplicates, score_hands, segments
from app.services.clock.recognizer import LabelHintRecognizer
from app.services.clock.synthetic import ClockSpec, HandSpec, make_clock
from app.services.clock.types import Circle, ClockInput, Stroke, active, to_strokes

HOUR_OK = HandSpec(angle=335.0, length_r=0.5)
MINUTE_OK = HandSpec(angle=60.0, length_r=0.75)
CIRCLE = Circle(cx=0.0, cy=0.0, r=100.0)


def hands_of(data: ClockInput) -> HandsResult:
    strokes = to_strokes(data)
    circle = score_contour(active(strokes, "contour"), data.canvas.width, data.canvas.height).circle
    return score_hands(active(strokes, "hands"), circle, LabelHintRecognizer())


def codes(res: HandsResult) -> set[str]:
    return {f.code for f in res.findings}


def role(res: HandsResult, name: str) -> Hand:
    return next(h for h in res.hands if h.role == name)


def hand_stroke(*points: tuple[float, float]) -> Stroke:
    return Stroke(np.array(points, dtype=float), np.arange(len(points)), "hands", False, 0)


def test_perfect_hands_score_4() -> None:
    res = hands_of(make_clock())
    assert res.score == 4
    assert codes(res) == {"HANDS_OK"}
    hour, minute = role(res, "hour"), role(res, "minute")
    assert hour.angle == pytest.approx(335, abs=3) and hour.length_r == pytest.approx(0.5, abs=0.03)
    assert minute.angle == pytest.approx(60, abs=3) and minute.length_r == pytest.approx(0.75, abs=0.03)


def test_case3_minute_hand_on_10() -> None:
    res = hands_of(make_clock(hands=(HOUR_OK, HandSpec(angle=300.0, length_r=0.75))))
    assert res.score == 2
    assert "HAND_MINUTE_AT_10" in codes(res)


def test_case4_equal_length_correct_position() -> None:
    res = hands_of(make_clock(hands=(HandSpec(335.0, 0.65), HandSpec(60.0, 0.65))))
    assert res.score == 3
    assert codes(res) == {"HANDS_SIZE_EQUAL"}


def test_case5_hour_hand_between_11_and_12_minor_error() -> None:
    res = hands_of(make_clock(hands=(HandSpec(352.0, 0.5), MINUTE_OK)))  # ошибка ≈17° — «лёгкая»
    assert role(res, "hour").status == "minor"
    assert res.score == 3
    assert "HAND_HOUR_WRONG" in codes(res)


def test_case6_one_hand() -> None:
    res = hands_of(make_clock(hands=(MINUTE_OK,)))
    assert res.score == 1
    assert codes(res) == {"HANDS_ONE"}


def test_case7_no_hands() -> None:
    res = hands_of(make_clock(hands=()))
    assert res.score == 0
    assert codes(res) == {"HANDS_NONE"}


def test_digital_time_instead_of_hands() -> None:
    res = hands_of(make_clock(hands_digital=True))
    assert res.score == 1
    assert codes(res) == {"HANDS_DIGITAL"}
    assert res.digital_digits >= 3


def test_case14_tick_one_stroke() -> None:
    res = hands_of(make_clock(hands_style="tick"))
    assert res.score == 4
    assert codes(res) == {"HANDS_OK"}


def test_case15_arrowheads() -> None:
    hands = (HandSpec(335.0, 0.5, arrowhead=True), HandSpec(60.0, 0.75, arrowhead=True))
    res = hands_of(make_clock(hands=hands))
    assert res.score == 4
    assert len(res.hands) == 2


def test_case19_four_radial_lines() -> None:
    hands = tuple(HandSpec(angle=a, length_r=0.6) for a in (0.0, 90.0, 180.0, 270.0))
    res = hands_of(make_clock(hands=hands))
    assert res.score == 0
    assert codes(res) == {"HANDS_MANY"}


def test_case22_hands_on_11_and_10_long_on_10() -> None:
    res = hands_of(make_clock(hands=(HandSpec(330.0, 0.5), HandSpec(300.0, 0.75))))
    assert role(res, "minute").angle == pytest.approx(300, abs=3)
    assert res.score == 2
    assert "HAND_MINUTE_AT_10" in codes(res)


def test_three_hands_best_two_and_extra() -> None:
    res = hands_of(make_clock(hands=(HOUR_OK, MINUTE_OK, HandSpec(180.0, 0.6))))
    assert res.score == 2
    assert "HANDS_EXTRA" in codes(res)
    assert role(res, "hour").angle == pytest.approx(335, abs=3)
    assert role(res, "minute").angle == pytest.approx(60, abs=3)


def test_gross_hour_error() -> None:
    res = hands_of(make_clock(hands=(HandSpec(270.0, 0.5), MINUTE_OK)))
    assert res.score == 2
    assert {"points_to": 9} in [f.params for f in res.findings if f.code == "HAND_HOUR_WRONG"]


def test_double_traced_hands_are_merged() -> None:
    res = hands_of(make_clock(double_trace=True))
    assert res.score == 4
    assert len(res.hands) == 2


def test_undone_and_cleared_hand_strokes_ignored() -> None:
    res = hands_of(make_clock(clear_hands=True))
    assert res.score == 4


def test_short_strokes_near_center_are_not_hands() -> None:
    res = hands_of(make_clock(hands=(HandSpec(335.0, 0.2), HandSpec(60.0, 0.15))))
    assert res.score == 0  # короче 0.25R — не радиальные сегменты


@pytest.mark.parametrize("seed", range(20))
def test_hands_scores_stable_under_jitter(seed: int) -> None:
    assert hands_of(make_clock(seed=seed)).score == 4
    assert hands_of(make_clock(seed=seed, hands_style="tick")).score == 4
    assert hands_of(make_clock(seed=seed, double_trace=True)).score == 4
    assert hands_of(make_clock(seed=seed, hands_digital=True)).score == 1
    assert hands_of(make_clock(seed=seed, hands=(HandSpec(352.0, 0.5), MINUTE_OK))).score == 3
    assert hands_of(make_clock(seed=seed, hands=(HandSpec(330.0, 0.5), HandSpec(300.0, 0.75)))).score == 2


@pytest.mark.parametrize("scale", [0.5, 2.0])
def test_hands_scale_invariant(scale: float) -> None:
    assert hands_of(make_clock(scale=scale)).score == 4
    assert (
        hands_of(
            make_clock(ClockSpec(scale=scale, hands=(HandSpec(335.0, 0.65), HandSpec(60.0, 0.65))))
        ).score
        == 3
    )


def test_score_hands_selects_active_hands_from_all_strokes() -> None:
    data = make_clock(hands=(), clear_hands=True)
    strokes = to_strokes(data)
    circle = score_contour(strokes, data.canvas.width, data.canvas.height).circle
    res = score_hands(strokes, circle, LabelHintRecognizer())
    assert res.score == res.digital_digits == 0
    assert codes(res) == {"HANDS_NONE"}


@pytest.mark.parametrize("reverse", [False, True])
def test_center_and_kink_split_use_the_whole_stroke(reverse: bool) -> None:
    # Оба конца штриха дальше 0.4R, но излом на 0.36R отрезает дальний конец.
    points = [(-55, 0), (36, 0), (46, -31)]
    if reverse:
        points.reverse()
    res = score_hands([hand_stroke(*points)], CIRCLE, LabelHintRecognizer())
    assert sorted(h.angle for h in res.hands) == [90.0, 270.0]
    assert sorted(h.tip for h in res.hands) == [(-55, 0), (36, 0)]


def test_straight_stroke_splits_at_closest_point_between_samples() -> None:
    parts = segments([hand_stroke((-55.3, 20), (70.2, 20))], CIRCLE)
    assert len(parts) == 2
    assert parts[0][-1] == pytest.approx((0, 20))
    assert parts[1][0] == pytest.approx((0, 20))


@pytest.mark.parametrize("turn, parts", [(55.0, 1), (64.0, 2)])
@pytest.mark.parametrize("reverse", [False, True])
def test_sparse_stroke_retains_kink_between_samples(turn: float, parts: int, reverse: bool) -> None:
    tip = (55.5, 0)
    angle = math.radians(turn)
    points = [(0, 0), tip, (tip[0] + 15 * math.cos(angle), 15 * math.sin(angle))]
    if reverse:
        points.reverse()
    stroke = hand_stroke(*points)
    assert len(segments([stroke], CIRCLE)) == parts
    res = score_hands([stroke], CIRCLE, LabelHintRecognizer())
    assert res.score == 1
    assert res.hands[0].tip == pytest.approx(tip if parts == 2 else points[0 if reverse else -1])


@pytest.mark.parametrize("reverse", [False, True])
def test_short_attached_arrowhead_does_not_shorten_shaft(reverse: bool) -> None:
    points = [(0, 0), (75, 0), (73, 0.9)]
    if reverse:
        points.reverse()
    res = score_hands([hand_stroke(*points)], CIRCLE, LabelHintRecognizer())
    assert len(res.hands) == 1
    assert res.hands[0].tip == (75, 0)
    assert res.hands[0].length_r == 0.75


def test_sparse_one_stroke_arrowhead_keeps_separate_corners() -> None:
    points = [(0, 0), (75, 0), (69, -6), (75, 0), (69, 6)]
    stroke = hand_stroke(*points)
    assert len(segments([stroke], CIRCLE)) == 4
    res = score_hands([stroke], CIRCLE, LabelHintRecognizer())
    assert res.score == 1
    assert res.hands[0].tip == (75, 0)


def test_short_strokes_are_filtered_and_long_strokes_resampled() -> None:
    too_short = hand_stroke((0, 0), (4, 0))
    enough = hand_stroke((0, 0), (65, 0))
    (part,) = segments([too_short, enough], CIRCLE)
    assert part[0] == pytest.approx((0, 0))
    assert part[-1] == pytest.approx((65, 0))
    assert np.diff(part[:, 0]).max() <= cfg.HAND_RESAMPLE_STEP_R * CIRCLE.r


def test_long_through_stroke_keeps_center_cut_when_resampling_is_capped() -> None:
    stroke = hand_stroke((-65000, 0), (65000, 0))
    first, second = segments([stroke], CIRCLE)
    assert len(first) + len(second) <= cfg.MAX_RESAMPLED_POINTS + 2
    assert first[-1] == pytest.approx((0, 0))
    assert second[0] == pytest.approx((0, 0))


def test_smooth_curved_stroke_fails_straightness_filter() -> None:
    angles = np.linspace(0, math.pi, 50)
    points = [(25 * (1 - math.cos(a)), 25 * math.sin(a)) for a in angles]
    res = score_hands([hand_stroke(*points)], CIRCLE, LabelHintRecognizer())
    assert res.score == 0
    assert codes(res) == {"HANDS_NONE"}


def test_duplicate_merge_across_12_keeps_longest_tip_and_respects_strict_angle() -> None:
    short = Hand(3.0, 0.50, (3, -50))
    long = Hand(355.0, 0.70, (-6, -70))
    separate = Hand(7.0, 0.65, (8, -65))
    assert merge_duplicates([short, separate, long]) == [long, separate]


def test_assignment_does_not_change_input_hands() -> None:
    hand_11 = Hand(330.0, 0.5, (-25, -43))
    hand_10 = Hand(300.0, 0.75, (-65, -38))
    hour, minute, extras = assign([hand_10, hand_11])
    assert hour.role == "hour" and hour.tip == hand_11.tip
    assert minute.role == "minute" and minute.tip == hand_10.tip
    assert hand_11.role == hand_10.role == "extra"
    assert hand_11.target is hand_10.target is None
    assert extras == []


@pytest.mark.parametrize(
    "angle, score, status, code, params",
    [
        (80.0, 3, "minor", "HAND_MINUTE_WRONG", {"points_to": 3}),
        (119.0, 2, "gross", "HAND_MINUTE_WRONG", {"points_to": 4}),
        (287.0, 2, "gross", "HAND_MINUTE_AT_10", {}),
        (317.0, 2, "gross", "HAND_MINUTE_WRONG", {"points_to": 11}),
    ],
)
def test_minute_error_findings(
    angle: float, score: int, status: str, code: str, params: dict[str, int]
) -> None:
    res = hands_of(make_clock(hands=(HOUR_OK, HandSpec(angle, 0.75))))
    minute = role(res, "minute")
    assert res.score == score
    assert minute.status == status
    assert minute.target == cfg.MINUTE_TARGET_DEG
    assert minute.error == pytest.approx((angle - cfg.MINUTE_TARGET_DEG + 180) % 360 - 180, abs=3)
    assert [(f.code, f.severity, f.params) for f in res.findings] == [
        (code, "major" if status == "gross" else "minor", params)
    ]


@pytest.mark.parametrize("count, score, finding", [(2, 0, "HANDS_NONE"), (3, 1, "HANDS_DIGITAL")])
def test_digital_fallback_uses_digit_readability(count: int, score: int, finding: str) -> None:
    class Recognizer:
        def predict(self, glyphs: list[list[Stroke]]) -> list[np.ndarray]:
            probabilities = np.full(10, 0.05)
            probabilities[1] = 0.55
            return [probabilities] * len(glyphs)

    strokes = [hand_stroke((10 * i, 5), (10 * i, 20)) for i in range(count)]
    res = score_hands(strokes, CIRCLE, Recognizer())
    assert res.score == score
    assert res.digital_digits == count
    assert codes(res) == {finding}
