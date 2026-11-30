"""Задача 1.4: стрелки (ТЗ 8.1.4, шаг C; ТЗ 15.2 №3–7, 14, 15, 19, 22)."""

from __future__ import annotations

import pytest

from app.services.clock.contour import score_contour
from app.services.clock.hands import HandsResult, score_hands
from app.services.clock.recognizer import LabelHintRecognizer
from app.services.clock.synthetic import ClockSpec, HandSpec, make_clock
from app.services.clock.types import ClockInput, active, to_strokes

HOUR_OK = HandSpec(angle=335.0, length_r=0.5)
MINUTE_OK = HandSpec(angle=60.0, length_r=0.75)


def hands_of(data: ClockInput) -> HandsResult:
    strokes = to_strokes(data)
    circle = score_contour(active(strokes, "contour"), data.canvas.width, data.canvas.height).circle
    return score_hands(active(strokes, "hands"), circle, LabelHintRecognizer())


def codes(res: HandsResult) -> set[str]:
    return {f.code for f in res.findings}


def role(res: HandsResult, name: str):
    return next(h for h in res.hands if h.role == name)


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
