"""Задача 1.3: цифры (ТЗ 8.1.4, шаг B; ТЗ 15.2 №2, 8, 9, 10, 16, 20, 21)."""

from __future__ import annotations

import numpy as np
import pytest

from app.services.clock import config as cfg
from app.services.clock.contour import score_contour
from app.services.clock.numbers import Glyph, NumbersResult, score_numbers, try_split
from app.services.clock.recognizer import LabelHintRecognizer
from app.services.clock.synthetic import ClockSpec, make_clock
from app.services.clock.types import Circle, ClockInput, Stroke, active, to_strokes


def codes(res: NumbersResult) -> set[str]:
    return {f.code for f in res.findings}


def param(res: NumbersResult, code: str) -> dict:
    return next(f.params for f in res.findings if f.code == code)


def numbers_of(data: ClockInput, recognizer=None) -> NumbersResult:
    strokes = to_strokes(data)
    circle = score_contour(active(strokes, "contour"), data.canvas.width, data.canvas.height).circle
    res, _ = score_numbers(active(strokes, "numbers"), circle, recognizer or LabelHintRecognizer())
    return res


class TweakedRecognizer(LabelHintRecognizer):
    """LabelHint, но для глифов с заданной меткой возвращает заданное распределение."""

    def __init__(self, overrides: dict[str, dict[int, float]]) -> None:
        self.overrides = overrides

    def predict(self, glyphs):
        out = super().predict(glyphs)
        for i, glyph in enumerate(glyphs):
            labels = {s.label for s in glyph}
            if len(labels) == 1 and (label := next(iter(labels))) in self.overrides:
                probs = np.full(10, 0.0)
                for d, p in self.overrides[label].items():
                    probs[d] = p
                rest = 1.0 - probs.sum()
                free = [d for d in range(10) if d not in self.overrides[label]]
                probs[free] = rest / len(free)
                out[i] = probs
        return out


def test_case1_perfect_numbers_score_4() -> None:
    res = numbers_of(make_clock())
    assert res.score == 4
    assert codes(res) == {"NUMBERS_OK"}
    assert sorted(num.n for num in res.numbers) == list(range(1, 13))
    assert res.missing == [] and res.extras_count == 0 and res.duplicates == []
    assert res.digit_order == list(range(1, 13))
    assert all(abs(num.r - 0.82) < 0.05 for num in res.numbers)


def test_case2_missing_4_and_9() -> None:
    res = numbers_of(make_clock(missing=frozenset({4, 9})))
    assert res.score == 2
    assert param(res, "NUMBERS_MISSING") == {"numbers": [4, 9]}


def test_case8_counterclockwise() -> None:
    res = numbers_of(make_clock(ccw=True))
    assert res.ccw
    assert res.score == 2
    assert "NUMBERS_CCW" in codes(res)


def test_case9_all_numbers_on_right_half() -> None:
    res = numbers_of(make_clock(half="right"))
    assert res.crowded_half and res.gross_distortion
    assert res.score == 2
    assert "NUMBERS_CROWDED" in codes(res)


def test_case10_five_numbers_outside() -> None:
    outside = {1: 1.35, 3: 1.35, 5: 1.35, 7: 1.35, 9: 1.35}
    res = numbers_of(make_clock(radius_overrides=outside))
    assert res.outside == [1, 3, 5, 7, 9]
    assert res.gross_distortion
    assert res.score == 2
    assert param(res, "NUMBERS_OUTSIDE") == {"numbers": [1, 3, 5, 7, 9]}


def test_case16_twelve_drawn_twice() -> None:
    res = numbers_of(make_clock(duplicates=(12,)))
    assert res.score == 2
    assert param(res, "NUMBERS_DUPLICATE") == {"numbers": [12]}


def test_case20_two_digit_numbers_assembled() -> None:
    res = numbers_of(make_clock())
    two_digit = {num.n: num for num in res.numbers if num.n >= 10}
    assert set(two_digit) == {10, 11, 12}
    assert all(len(num.glyphs) == 2 for num in two_digit.values())
    assert [g.digit for g in two_digit[10].glyphs] == [1, 0]
    assert [g.digit for g in two_digit[11].glyphs] == [1, 1]
    assert [g.digit for g in two_digit[12].glyphs] == [1, 2]


def test_case21_large_handwriting_11_and_12_almost_touch() -> None:
    spec = ClockSpec(digit_height_r=0.25, angle_overrides={11: 344.0})  # ошибка 14° — ещё не смещение
    data = make_clock(spec)
    res = numbers_of(data)
    by_n = {num.n: num for num in res.numbers}
    assert 11 in by_n and 12 in by_n
    h = 0.25 * spec.radius
    gap = by_n[12].bbox[0] - by_n[11].bbox[2]
    # Почти касаются: зазор меньше порога склейки 0.6h, но цифры — разные глифы.
    assert cfg.GLYPH_PAD_R * spec.radius < gap < cfg.MERGE_MAX_GAP_H * h
    assert res.score == 4
    assert sorted(by_n) == list(range(1, 13))


def test_one_minor_misplacement_still_4_two_give_3() -> None:
    # Смещённые числа — на внутреннем кольце, чтобы не налезать на соседей (r = 0.6 — не «у центра»).
    inner = {4: 0.6, 8: 0.6}
    assert numbers_of(make_clock(angle_offsets={4: 30.0}, radius_overrides=inner)).score == 4
    res = numbers_of(make_clock(angle_offsets={4: 30.0, 8: -30.0}, radius_overrides=inner))
    assert res.score == 3
    assert res.misplaced_minor == [4, 8]
    assert param(res, "NUMBERS_MISPLACED") == {"numbers": [4, 8]}


def test_one_gross_misplacement_gives_3() -> None:
    res = numbers_of(make_clock(angle_offsets={5: 60.0}, radius_overrides={5: 0.6}))
    assert res.misplaced_gross == [5]
    assert res.score == 3


def test_missing_plus_ccw_gives_1() -> None:
    res = numbers_of(make_clock(ccw=True, missing=frozenset({7})))
    assert res.score == 1


def test_fewer_than_four_valid_numbers_gives_0() -> None:
    res = numbers_of(make_clock(missing=frozenset(range(4, 13))))
    assert sorted(num.n for num in res.numbers) == [1, 2, 3]
    assert res.score == 0


def test_lone_zero_is_extra() -> None:
    res = numbers_of(make_clock(extra_numbers=(("0", 45.0, 0.55),)))
    assert res.extras_count == 1
    assert res.score == 2
    assert param(res, "NUMBERS_EXTRA") == {"count": 1}


def test_number_near_center_is_center_crowded_and_misplaced() -> None:
    res = numbers_of(make_clock(radius_overrides={6: 0.25}))
    assert res.center_crowded == [6]
    assert 6 in res.misplaced_minor
    assert "NUMBERS_CENTER_CROWDED" in codes(res)


def test_context_decoding_when_cnn_is_unsure() -> None:
    # CNN не уверена в «4» (top-1 «9» = 0.4), но даёт «4» ≥ 0.2 → по положению выбираем 4.
    res = numbers_of(make_clock(), TweakedRecognizer({"4": {9: 0.4, 4: 0.35}}))
    four = next(num for num in res.numbers if num.n == 4)
    assert four.decoded_with_context
    assert res.score == 4


def test_confident_wrong_digit_is_not_hidden_by_position() -> None:
    # Уверенная «9» на месте «4» — ошибка человека, контекст её не исправляет.
    res = numbers_of(make_clock(), TweakedRecognizer({"4": {9: 0.9}}))
    assert 4 in res.missing
    assert 9 in res.duplicates
    assert not any(num.decoded_with_context for num in res.numbers)


def test_unreadable_glyph_counts_as_missing() -> None:
    res = numbers_of(make_clock(), TweakedRecognizer({"7": {}}))  # равномерно — не читается
    assert 7 in res.missing
    assert res.unreadable_count == 1
    assert param(res, "NUMBERS_UNREADABLE") == {"count": 1}


def test_large_scribble_is_unrecognized_extra() -> None:
    data = make_clock()
    payload = data.model_dump(by_alias=True)
    t0 = payload["strokes"][-1]["points"][-1][2]
    payload["strokes"].append(
        {"phase": "numbers", "undone": False, "points": [[100, 150, t0 + 10, 0.5], [260, 210, t0 + 50, 0.5]]}
    )
    res = numbers_of(ClockInput.model_validate(payload))
    assert len(res.unrecognized) == 1
    assert res.extras_count == 1
    assert res.score == 2


def test_dots_are_ignored() -> None:
    data = make_clock()
    payload = data.model_dump(by_alias=True)
    payload["strokes"].append(
        {"phase": "numbers", "undone": False, "points": [[200, 200, 1, 0.5], [200.5, 200, 2, 0.5]]}
    )
    assert numbers_of(ClockInput.model_validate(payload)).score == 4


def test_split_of_touching_two_digit_glyph() -> None:
    def stroke(points, label, order):
        arr = np.asarray(points, dtype=float)
        return Stroke(
            pts=arr, t=np.arange(len(arr)) * 10.0, phase="numbers", undone=False, order=order, label=label
        )

    one = stroke([[0.0, 0.0], [0.3, 0.0], [0.3, 10.0]], "1", 0)
    two = stroke([[1.8, 2.0], [7.0, 0.0], [14.0, 2.0], [2.0, 10.0], [14.0, 10.0]], "2", 1)
    glyph = Glyph(strokes=[one, two], bbox=(0.0, 0.0, 14.0, 10.0), first_t=0.0)
    assert try_split(glyph, radius=100.0, recognizer=LabelHintRecognizer())
    assert glyph.split_number == 12


def test_narrow_glyph_is_not_split() -> None:
    one = Stroke(pts=np.array([[0.0, 0.0], [0.0, 10.0]]), t=np.array([0.0, 10.0]), phase="numbers",
                 undone=False, order=0, label="1")  # fmt: skip
    glyph = Glyph(strokes=[one], bbox=(0.0, 0.0, 0.0, 10.0), first_t=0.0)
    assert not try_split(glyph, radius=100.0, recognizer=LabelHintRecognizer())


@pytest.mark.parametrize("seed", range(20))
def test_scores_stable_under_jitter(seed: int) -> None:
    assert numbers_of(make_clock(seed=seed)).score == 4
    assert numbers_of(make_clock(seed=seed, missing=frozenset({4, 9}))).score == 2
    assert numbers_of(make_clock(seed=seed, ccw=True)).score == 2


@pytest.mark.parametrize("scale", [0.5, 2.0])
def test_numbers_scale_invariant(scale: float) -> None:
    assert numbers_of(make_clock(scale=scale)).score == 4
    assert numbers_of(make_clock(scale=scale, missing=frozenset({4, 9}))).score == 2


def test_evaluation_does_not_mutate_glyphs() -> None:
    strokes = to_strokes(make_clock())
    circle = score_contour(active(strokes, "contour"), 360, 360).circle
    rec = TweakedRecognizer({"4": {9: 0.4, 4: 0.35}})
    _, glyphs = score_numbers(active(strokes, "numbers"), circle, rec)
    assert not any(g.decoded_with_context for g in glyphs)
    other = Circle(cx=circle.cx + 1, cy=circle.cy, r=circle.r)
    from app.services.clock.numbers import evaluate_numbers

    assert evaluate_numbers(glyphs, other).score == 4
