"""Геометрия и тайминг фикстур для сценариев ТЗ 15.2."""

from __future__ import annotations

from itertools import pairwise

import numpy as np
import pytest

from app.services.clock import config as cfg
from app.services.clock.geometry import angle_deg, bbox
from app.services.clock.synthetic import ClockSpec, HandSpec, make_clock
from app.services.clock.types import ClockInput, Stroke, active, to_strokes


def split_by_number(data: ClockInput) -> list[list[Stroke]]:
    groups: list[list[Stroke]] = []
    for stroke in active(to_strokes(data), "numbers"):
        if not groups or stroke.start_t - groups[-1][-1].end_t >= 500:
            groups.append([])
        groups[-1].append(stroke)
    return groups


def number_boxes(data: ClockInput) -> np.ndarray:
    return np.array([bbox(np.concatenate([s.pts for s in group])) for group in split_by_number(data)])


@pytest.mark.parametrize("seed", range(20))
def test_cases20_and21_labels_and_spacing_for_double_digits(seed: int) -> None:
    for spec in (ClockSpec(seed=seed), ClockSpec(seed=seed, digit_height_r=0.25, angle_offsets={11: 15})):
        data = make_clock(spec)
        groups = split_by_number(data)
        assert len(groups) == 12
        for group, digits in zip(groups[-3:], ("10", "11", "12"), strict=True):
            assert [s.label for s in group] == list(digits)
            left, right = [bbox(s.pts) for s in group]
            gap = right[0] - left[2]
            height = max(left[3] - left[1], right[3] - right[1])
            assert 0.025 * spec.radius < gap < 0.05 * spec.radius
            assert gap < cfg.MERGE_MAX_GAP_H * height
        if spec.digit_height_r == 0.25:
            boxes = number_boxes(data)
            assert 0.03 < (boxes[-1, 0] - boxes[-2, 2]) / spec.radius < 0.07


@pytest.mark.parametrize("pause_s", [0.5, 3.0])
def test_number_pauses_are_measured_between_actual_strokes(pause_s: float) -> None:
    groups = split_by_number(make_clock(pause_range_s=(pause_s, pause_s), duplicates=(12,)))
    assert len(groups) == 13
    assert [s.label for s in groups[-1]] == ["1", "2"]
    assert all(after[0].start_t - before[-1].end_t == pause_s * 1000 for before, after in pairwise(groups))


def test_number_position_overrides_and_missing_labels() -> None:
    spec = ClockSpec(
        missing=frozenset({4, 9}),
        angle_offsets={1: 12},
        angle_overrides={2: 67},
        radius_overrides={2: 1.4},
        center_offset=(-10, 5),
    )
    data = make_clock(spec)
    groups = split_by_number(data)
    assert [group[0].label for group in groups] == list("1235678111")
    x_min, y_min, x_max, y_max = number_boxes(data).T
    dx, dy = (x_min + x_max) / 2 - 170, (y_min + y_max) / 2 - 185
    assert angle_deg(dx[0], dy[0], 0, 0) == pytest.approx(42, abs=0.5)
    assert angle_deg(dx[1], dy[1], 0, 0) == pytest.approx(67, abs=0.5)
    assert np.hypot(dx[1], dy[1]) / spec.radius == pytest.approx(1.4, abs=0.01)


@pytest.mark.parametrize(("options", "first_angle"), [({"ccw": True}, 330), ({"half": "right"}, 28.6)])
def test_number_layout_options(options: dict[str, object], first_angle: float) -> None:
    boxes = number_boxes(make_clock(**options))
    assert len(boxes) == 12
    centers = (boxes[:, :2] + boxes[:, 2:]) / 2
    angle = angle_deg(*centers[0], 180, 180)
    assert angle == pytest.approx(first_angle, abs=0.5)
    if options.get("half") is not None:
        assert np.all(centers[:, 0] > 180)


def test_tick_draws_requested_tips_and_can_include_arrowheads() -> None:
    hands = (HandSpec(352, 0.5, arrowhead=True), HandSpec(60, 0.75, arrowhead=True))
    tick, *barbs = active(to_strokes(make_clock(hands=hands, hands_style="tick")), "hands")
    assert len(barbs) == 4
    assert np.min(np.linalg.norm(tick.pts - [180, 180], axis=1)) < 0.01 * 140
    for tip, hand, head in zip(tick.pts[[0, -1]], hands, (barbs[:2], barbs[2:]), strict=True):
        assert angle_deg(*tip, 180, 180) == pytest.approx(hand.angle, abs=1)
        assert np.linalg.norm(tip - [180, 180]) / 140 == pytest.approx(hand.length_r, abs=0.01)
        for barb in head:
            assert np.linalg.norm(tip - barb.pts[0]) < 0.02 * 140
            assert 0.07 < barb.length / 140 < 0.16


@pytest.mark.parametrize("angles", [(), (330,), (330, 300), (0, 90, 180, 270)])
def test_independent_hands_follow_requested_directions(angles: tuple[int, ...]) -> None:
    hands = tuple(HandSpec(a, 0.5 if i == 0 else 0.75) for i, a in enumerate(angles))
    strokes = active(to_strokes(make_clock(hands=hands)), "hands")
    assert len(strokes) == len(hands)
    for stroke, hand in zip(strokes, hands, strict=True):
        tip = stroke.pts[-1]
        angle = angle_deg(*tip, 180, 180)
        assert (angle - hand.angle + 180) % 360 - 180 == pytest.approx(0, abs=1)
        assert np.linalg.norm(tip - [180, 180]) / 140 == pytest.approx(hand.length_r, abs=0.01)


def test_corrections_keep_undone_strokes_and_match_event_phases() -> None:
    data = make_clock(undo_strokes=2, clear_hands=True)
    strokes = to_strokes(data)
    undone = [s for s in strokes if s.undone]
    assert [(e.type, e.phase) for e in data.events] == [
        ("undo", "numbers"),
        ("undo", "numbers"),
        ("clear", "hands"),
    ]
    assert len(undone) == len(data.events)
    for stroke, event in zip(undone, data.events, strict=True):
        assert stroke.phase == event.phase
        assert stroke.end_t < event.t
    assert len(active(strokes, "hands")) == 2
    assert len(split_by_number(data)) == 12


@pytest.mark.parametrize("radius", [0, -1, float("inf")])
def test_synthetic_rejects_invalid_radius(radius: float) -> None:
    with pytest.raises(ValueError, match="positive radius"):
        make_clock(radius=radius)


def test_synthetic_rejects_over_budget_before_allocating_points() -> None:
    with pytest.raises(ValueError, match="too many points"):
        make_clock(hands=(HandSpec(60, 1e6),))
