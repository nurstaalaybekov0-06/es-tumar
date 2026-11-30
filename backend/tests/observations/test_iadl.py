"""Повседневные дела (Lawton IADL, 8 областей): подсчёт и потеря самостоятельности (ТЗ 8.15.2)."""

from __future__ import annotations

from app.services.observations.config import IADL_AREAS
from app.services.observations.iadl import iadl_flags, score_iadl

ALL_SELF = dict.fromkeys(IADL_AREAS, "self")


def test_areas_follow_tz() -> None:
    assert IADL_AREAS == (
        "phone",
        "shopping",
        "cooking",
        "housekeeping",
        "laundry",
        "transport",
        "medication",
        "money",
    )


def test_independent_count_among_applicable() -> None:
    answers = {**ALL_SELF, "cooking": "never", "laundry": "light_help", "money": "full_help"}
    result = score_iadl(answers)
    assert result.independent_count == 5
    assert result.applicable == 7 and result.valid


def test_never_did_is_excluded_and_all_never_is_invalid() -> None:
    result = score_iadl(dict.fromkeys(IADL_AREAS, "never"))
    assert result.applicable == 0 and result.independent_count == 0
    assert not result.valid


def test_loss_of_area_gives_flag_in_area_order() -> None:
    now = {**ALL_SELF, "money": "light_help", "medication": "not_doing", "phone": "full_help"}
    assert iadl_flags(now, previous=ALL_SELF) == [
        "iadl_loss:phone",
        "iadl_loss:medication",
        "iadl_loss:money",
    ]


def test_no_loss_without_previous_or_when_not_self_before() -> None:
    now = {**ALL_SELF, "money": "full_help"}
    assert iadl_flags(now, previous=None) == []
    before = {**ALL_SELF, "money": "light_help"}
    assert iadl_flags(now, previous=before) == []  # уже была с помощью — не новая потеря


def test_never_did_now_or_before_is_not_a_loss() -> None:
    assert iadl_flags({**ALL_SELF, "cooking": "never"}, previous=ALL_SELF) == []
    assert iadl_flags({**ALL_SELF, "cooking": "full_help"}, previous={**ALL_SELF, "cooking": "never"}) == []
