"""Метрики времени и история исправлений теста часов (ТЗ 8.1.5)."""

from __future__ import annotations

import pytest

from app.services.clock.recognizer import LabelHintRecognizer
from app.services.clock.scorer import score_clock
from app.services.clock.synthetic import make_clock
from app.services.clock.types import Canvas, ClockInput, EventIn, PhaseName, PhaseTiming, StrokeIn


def stroke(
    phase: PhaseName, start: int, end: int, x: int = 10, label: str | None = None, undone: bool = False
) -> StrokeIn:
    return StrokeIn(phase=phase, undone=undone, label=label, points=[(x, 60, start, 0.5), (x, 80, end, 0.5)])


def test_process_computes_all_metrics_from_times_and_events() -> None:
    data = ClockInput(
        canvas=Canvas(width=360, height=400),
        phases=[
            PhaseTiming(name="hands", shown_at=10_000, done_at=25_999),
            PhaseTiming(name="contour", shown_at=100, done_at=1_100),
            PhaseTiming(name="numbers", shown_at=1_200, done_at=8_000),
        ],
        strokes=[
            stroke("contour", 200, 400, undone=True),
            stroke("numbers", 1_400, 1_600, undone=True),
            stroke("numbers", 4_600, 4_700),
            stroke("numbers", 7_701, 7_801),
            stroke("hands", 25_001, 25_002, undone=True),
        ],
        events=[EventIn(type="clear", phase="contour", t=401), EventIn(type="undo", phase="hands", t=25_003)],
    )
    p = score_clock(data, LabelHintRecognizer()).process
    assert p.total_time_s == 25.899
    assert (p.contour_time_s, p.numbers_time_s, p.hands_time_s) == (1.0, 6.8, 15.999)
    assert (p.latency_contour_s, p.latency_numbers_s, p.latency_hands_s) == (0.1, 0.2, 15.001)
    assert (p.undo_count, p.clear_count, p.stroke_count, p.long_pauses) == (1, 1, 5, 1)
    assert p.ink_time_s == 0.601
    assert p.think_time_s == 6.001
    assert p.think_ratio == pytest.approx(6.001 / (0.601 + 6.001), abs=0.0005)
    assert p.mean_speed == pytest.approx(100 / (144 * 0.601), abs=0.0005)


@pytest.mark.parametrize("over_threshold_ms", [0, 1])
def test_information_time_thresholds_use_unrounded_times(over_threshold_ms: int) -> None:
    start = 1_000 + 15_000 + over_threshold_ms
    data = ClockInput(
        canvas=Canvas(width=360, height=360),
        phases=[
            PhaseTiming(name="contour", shown_at=0, done_at=999),
            PhaseTiming(name="hands", shown_at=1_000, done_at=180_000 + over_threshold_ms),
        ],
        strokes=[stroke("hands", start, start + 1)],
    )
    res = score_clock(data, LabelHintRecognizer())
    expected = {"PROCESS_LONG_HANDS_LATENCY", "PROCESS_SLOW"} if over_threshold_ms else set()
    assert {f.code for f in res.findings if f.severity == "info"} == expected
    assert res.total == 0
    assert res.process.ink_time_s == 0.001
    assert res.process.think_ratio == 0.0
    assert res.process.mean_speed == pytest.approx(20 / (144 * 0.001), abs=0.0005)


@pytest.mark.parametrize("incomplete_phase", [False, True])
def test_gaps_stay_measurable_without_complete_phase_timings(incomplete_phase: bool) -> None:
    phases = (
        [PhaseTiming(name="contour", shown_at=0, done_at=100), PhaseTiming(name="numbers", shown_at=200)]
        if incomplete_phase
        else []
    )
    data = ClockInput(
        canvas=Canvas(width=300, height=300),
        phases=phases,
        strokes=[
            stroke("numbers", 5_601, 5_701),
            stroke("numbers", 400, 2_500),
            stroke("numbers", 500, 600, undone=True),
            stroke("numbers", 2_600, 2_600),
            stroke("hands", 10_000, 10_010),
        ],
    )
    p = score_clock(data, LabelHintRecognizer()).process
    assert p.total_time_s is None
    assert p.numbers_time_s is None
    assert p.latency_numbers_s == (0.2 if incomplete_phase else None)
    assert p.ink_time_s == 2.31
    assert p.think_time_s == 3.101
    assert p.long_pauses == 1


@pytest.mark.parametrize("correction", ["clear", "undo", None])
def test_digit_order_includes_erased_number_redrawn_in_same_place(correction: str | None) -> None:
    data = make_clock()
    # Стираем «12», затем снова рисуем его на том же месте вместе с другими числами.
    data.strokes[0:0] = [stroke("numbers", 10, 20, 174, "1", True), stroke("numbers", 30, 40, 184, "2", True)]
    if correction == "clear":
        data.events = [EventIn(type="clear", phase="numbers", t=50)]
    elif correction == "undo":
        data.events = [EventIn(type="undo", phase="numbers", t=t) for t in (50, 60)]
    res = score_clock(data, LabelHintRecognizer())
    assert res.process.digit_order == [12, *range(1, 13)]
    assert res.process.anchoring is False
    assert res.total == 10
    assert len(res.detected.numbers) == 12


def test_partly_undone_number_is_once_in_history_and_scored_using_visible_ink() -> None:
    data = ClockInput(
        canvas=Canvas(width=360, height=360),
        phases=[],
        strokes=[stroke("numbers", 10, 20, 174, "1"), stroke("numbers", 30, 40, 184, "2", True)],
        events=[EventIn(type="undo", phase="numbers", t=50)],
    )
    res = score_clock(data, LabelHintRecognizer())
    assert res.process.digit_order == [12]
    assert [n.n for n in res.detected.numbers] == [1]
