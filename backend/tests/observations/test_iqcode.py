"""Short IQCODE: подсчёт, валидность и флаги (ТЗ 8.15.1, 15.2 «Наблюдения»)."""

from __future__ import annotations

import pytest

from app.services.observations import config
from app.services.observations.iqcode import iqcode_flags, score_iqcode


def answers(values: list[int | str]) -> dict[str, int | str]:
    assert len(values) == 16
    return {str(i + 1): v for i, v in enumerate(values)}


def test_score_is_mean_of_answered_items() -> None:
    result = score_iqcode(answers([3] * 8 + [4] * 8))
    assert result.valid and result.answered == 16
    assert result.score == pytest.approx(3.5)


def test_dont_know_is_not_counted() -> None:
    result = score_iqcode(answers([5, 5, 5, "dk", "dk", "dk"] + [3] * 10))
    assert result.answered == 13 and result.valid
    assert result.score == pytest.approx((15 + 30) / 13)


def test_fewer_than_13_answers_is_invalid() -> None:
    result = score_iqcode(answers(["dk"] * 4 + [3] * 12))
    assert result.answered == 12
    assert not result.valid and result.score is None
    assert iqcode_flags(result, previous=None) == []


def test_all_dont_know_is_invalid_without_division_by_zero() -> None:
    result = score_iqcode(answers(["dk"] * 16))
    assert result == score_iqcode(answers(["dk"] * 16))
    assert not result.valid and result.score is None and result.answered == 0


def test_worse_items_are_answers_4_and_5() -> None:
    values: list[int | str] = [3] * 16
    values[1], values[13], values[4] = 4, 5, "dk"
    assert score_iqcode(answers(values)).worse == ("2", "14")


@pytest.mark.parametrize(
    ("values", "flag"),
    [
        ([3] * 16, False),
        ([3] * 9 + [4] * 4 + ["dk"] * 3, False),  # 43/13 ≈ 3.3077
        ([3] * 11 + [4] * 5, True),  # 3.3125 ≥ 3.31
        ([3] * 12 + [4] * 4, False),  # 3.25
    ],
)
def test_threshold_flag(values: list[int | str], flag: bool) -> None:
    flags = iqcode_flags(score_iqcode(answers(values)), previous=None)
    assert ("iqcode_threshold" in flags) is flag
    assert config.IQCODE_THRESHOLD == 3.31


def test_rise_of_025_against_previous_answers() -> None:
    before = score_iqcode(answers([3] * 16))  # 3.0
    after = score_iqcode(answers([3] * 12 + [4] * 4))  # 3.25: рост ровно 0.25
    assert iqcode_flags(after, previous=before) == ["iqcode_rise"]
    smaller = score_iqcode(answers([3] * 13 + [4] * 3))  # 3.1875
    assert iqcode_flags(smaller, previous=before) == []


def test_rise_with_dont_know_uses_exact_means() -> None:
    # Разность двух дробных средних, 44/13 и 40/13, больше порога роста.
    before = score_iqcode(answers(["dk"] * 3 + [3] * 12 + [4]))
    after = score_iqcode(answers(["dk"] * 3 + [3] * 8 + [4] * 5))
    assert after.score - before.score == pytest.approx(4 / 13)
    assert "iqcode_rise" in iqcode_flags(after, previous=before)


def test_rise_boundary_with_different_numbers_of_answers() -> None:
    before = score_iqcode(answers(["dk"] * 2 + [2] * 7 + [3] * 7))  # 35/14
    after = score_iqcode(answers([2] * 4 + [3] * 12))  # 44/16, рост ровно 0.25
    assert iqcode_flags(after, previous=before) == ["iqcode_rise"]

    below = score_iqcode(answers(["dk"] + [2] * 7 + [3] * 8))  # 38/15
    before = score_iqcode(answers(["dk"] * 2 + [2] * 10 + [3] * 4))  # 32/14, рост 52/210
    assert iqcode_flags(below, previous=before) == []

    above = score_iqcode(answers(["dk"] + [2] * 8 + [3] * 7))  # 37/15
    before = score_iqcode(answers(["dk"] * 2 + [2] * 11 + [3] * 3))  # 31/14, рост 53/210
    assert iqcode_flags(above, previous=before) == ["iqcode_rise"]


def test_no_rise_from_invalid_previous_or_on_decrease() -> None:
    invalid = score_iqcode(answers(["dk"] * 5 + [1] * 11))
    now = score_iqcode(answers([4] * 16))
    assert iqcode_flags(now, previous=invalid) == ["iqcode_threshold"]
    assert iqcode_flags(score_iqcode(answers([2] * 16)), previous=now) == []
