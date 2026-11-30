"""Валидация входа теста часов (ТЗ 8.1.3)."""

from __future__ import annotations

import json

import pytest
from pydantic import ValidationError

from app.services.clock.synthetic import make_clock
from app.services.clock.types import ClockInput


def _base() -> dict:
    return make_clock().model_dump(by_alias=True)


def test_roundtrip_with_label_alias() -> None:
    payload = _base()
    assert any("_label" in s for s in payload["strokes"])
    data = ClockInput.model_validate(payload)
    assert data.strokes[0].phase == "contour"
    assert type(data.strokes[0].points[0][2]) is int
    assert ClockInput.model_validate_json(data.model_dump_json(by_alias=True)) == data


def test_accepts_integral_float_milliseconds_from_previous_fixtures() -> None:
    payload = _base()
    payload["strokes"][0]["points"] = [[1, 1, 812.0, 0.5]]
    data = ClockInput.model_validate_json(json.dumps(payload))
    assert type(data.strokes[0].points[0][2]) is int
    assert data.strokes[0].points[0][2] == 812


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


def test_rejects_oversized_arrays_before_validating_points() -> None:
    payload = _base()
    payload["strokes"] = [{"phase": "numbers", "points": [None] * 20_001}]
    with pytest.raises(ValidationError, match="too many points") as caught:
        ClockInput.model_validate_json(json.dumps(payload))
    assert caught.value.error_count() == 1


def test_accepts_both_exact_limits_and_canvas_exit() -> None:
    payload = _base()
    # Координаты указателя могут выйти за границы холста. Повторённые точки допустимы.
    point = [-1.5, 410, 500, 1]
    stroke = {"phase": "contour", "points": [point] * 50}
    data = ClockInput.model_validate({**payload, "strokes": [stroke] * 400})
    assert len(data.strokes) == 400
    assert sum(len(s.points) for s in data.strokes) == 20_000
    assert data.strokes[0].points[0] == (-1.5, 410.0, 500, 1.0)


@pytest.mark.parametrize(
    "bad_point",
    [[float("nan"), 1, 1, 0.5], [1, float("inf"), 1, 0.5], [1, 1, -5, 0.5], [1, 1, 1, 1.5], [1, 2, 3]],
)
def test_rejects_bad_points(bad_point: list[float]) -> None:
    payload = _base()
    payload["strokes"][0]["points"][0] = bad_point
    with pytest.raises(ValidationError):
        ClockInput.model_validate(payload)


@pytest.mark.parametrize(
    "bad_point",
    [
        [1e308, 1, 1, 0.5],
        [1, 1, 1.5, 0.5],
        [1, 1, 10**100, 0.5],
        [1, 1, True, 0.5],
        ["1", 1, 1, 0.5],
        [1, 1, "1", 0.5],
        [1, 1, 1, True],
        [1, 1, 1, "0.5"],
    ],
)
def test_rejects_out_of_range_or_wrong_numeric_types(bad_point: list[object]) -> None:
    payload = _base()
    payload["strokes"][0]["points"][0] = bad_point
    with pytest.raises(ValidationError):
        ClockInput.model_validate(payload)


def test_rejects_backwards_stroke_time() -> None:
    payload = _base()
    payload["strokes"][0]["points"] = [[1, 1, 100, 0.5], [1, 1, 99, 0.5]]
    with pytest.raises(ValidationError, match="point times must be non-decreasing"):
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


def test_validates_events_and_undone() -> None:
    payload = _base()
    payload["events"] = [
        {"type": "clear", "phase": "contour", "t": 10.5},
        {"type": "undo", "phase": "numbers", "t": 11},
    ]
    payload["strokes"][0]["undone"] = True
    data = ClockInput.model_validate(payload)
    assert data.strokes[0].undone
    assert [(e.type, e.phase, e.t) for e in data.events] == [
        ("clear", "contour", 10.5),
        ("undo", "numbers", 11),
    ]
    payload["strokes"][0]["undone"] = "true"
    with pytest.raises(ValidationError, match="undone"):
        ClockInput.model_validate(payload)


@pytest.mark.parametrize(
    "changes",
    [{"type": "redo"}, {"phase": "face"}, {"t": -1}, {"t": float("inf")}, {"t": True}],
)
def test_rejects_invalid_events(changes: dict[str, object]) -> None:
    payload = _base()
    payload["events"] = [{"type": "undo", "phase": "numbers", "t": 11, **changes}]
    with pytest.raises(ValidationError, match="events"):
        ClockInput.model_validate(payload)


@pytest.mark.parametrize("label", ["", "12", "x", "²", "١", 7])
def test_rejects_non_digit_labels(label: object) -> None:
    payload = _base()
    payload["strokes"][0]["_label"] = label
    with pytest.raises(ValidationError, match="_label"):
        ClockInput.model_validate(payload)


@pytest.mark.parametrize(
    "timing", [{"shown_at": float("inf")}, {"done_at": float("inf")}, {"shown_at": 10, "done_at": 5}]
)
def test_rejects_invalid_phase_timing(timing: dict[str, object]) -> None:
    payload = _base()
    payload["phases"][0].update(timing)
    with pytest.raises(ValidationError, match="phases"):
        ClockInput.model_validate(payload)
