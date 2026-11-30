"""Валидация входа теста часов (ТЗ 8.1.3)."""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.services.clock.synthetic import make_clock
from app.services.clock.types import ClockInput


def _base() -> dict:
    return make_clock().model_dump(by_alias=True)


def test_roundtrip_with_label_alias() -> None:
    payload = _base()
    assert any("_label" in s for s in payload["strokes"])
    assert ClockInput.model_validate(payload).strokes[0].phase == "contour"


def test_rejects_more_than_400_strokes() -> None:
    payload = _base()
    stroke = {"phase": "numbers", "undone": False, "points": [[1, 1, 1, 0.5], [2, 2, 2, 0.5]]}
    payload["strokes"] = [stroke] * 401
    with pytest.raises(ValidationError):
        ClockInput.model_validate(payload)


def test_rejects_more_than_20000_points() -> None:
    payload = _base()
    payload["strokes"] = [
        {"phase": "numbers", "undone": False, "points": [[1, 1, i, 0.5] for i in range(10_001)]},
        {"phase": "numbers", "undone": False, "points": [[1, 1, i, 0.5] for i in range(10_000)]},
    ]
    with pytest.raises(ValidationError, match="too many points"):
        ClockInput.model_validate(payload)


@pytest.mark.parametrize(
    "bad_point",
    [[float("nan"), 1, 1, 0.5], [1, float("inf"), 1, 0.5], [1, 1, -5, 0.5], [1, 1, 1, 1.5], [1, 2, 3]],
)
def test_rejects_bad_points(bad_point: list[float]) -> None:
    payload = _base()
    payload["strokes"][0]["points"][0] = bad_point
    with pytest.raises(ValidationError):
        ClockInput.model_validate(payload)


def test_rejects_unknown_phase_and_extra_fields() -> None:
    payload = _base()
    payload["strokes"][0]["phase"] = "face"
    with pytest.raises(ValidationError):
        ClockInput.model_validate(payload)
    payload = _base()
    payload["unexpected"] = 1
    with pytest.raises(ValidationError):
        ClockInput.model_validate(payload)


def test_rejects_bad_canvas() -> None:
    payload = _base()
    payload["canvas"]["width"] = 0
    with pytest.raises(ValidationError):
        ClockInput.model_validate(payload)
