"""Метрики процесса рисования (ТЗ 8.1.5). На балл не влияют — только информативные находки."""

from __future__ import annotations

import math
from bisect import bisect_left
from collections import defaultdict
from dataclasses import dataclass, field

from app.services.clock import config as cfg
from app.services.clock.numbers import NumbersResult, evaluate_numbers, group_glyphs, recognize_glyphs
from app.services.clock.recognizer import DigitRecognizer
from app.services.clock.types import PHASES, Circle, ClockInput, EventIn, Finding, Stroke


@dataclass
class ProcessMetrics:
    total_time_s: float | None = None
    contour_time_s: float | None = None
    numbers_time_s: float | None = None
    hands_time_s: float | None = None
    latency_contour_s: float | None = None
    latency_numbers_s: float | None = None
    latency_hands_s: float | None = None
    ink_time_s: float = 0.0
    think_time_s: float = 0.0
    think_ratio: float | None = None
    long_pauses: int = 0
    undo_count: int = 0
    clear_count: int = 0
    stroke_count: int = 0
    digit_order: list[int] = field(default_factory=list)
    anchoring: bool = False
    mean_speed: float | None = None  # скорость пера, R/с
    findings: list[Finding] = field(default_factory=list)


def drawing_order(
    numbers: NumbersResult,
    strokes: list[Stroke],
    events: list[EventIn],
    circle: Circle,
    recognizer: DigitRecognizer,
) -> list[int]:
    """Восстановить узнаваемые числа в порядке рисования, включая стёртые попытки."""
    strokes = [s for s in strokes if s.phase == "numbers" and len(s.t)]
    if not any(s.undone for s in strokes):
        return numbers.digit_order

    corrections = sorted(e.t for e in events if e.phase == "numbers")
    attempts: dict[int, list[Stroke]] = defaultdict(list)
    for stroke in strokes:
        attempt = bisect_left(corrections, stroke.end_t)
        # Без события стирания разбираем отменённые штрихи отдельно от итогового рисунка.
        if attempt < len(corrections) or stroke.undone:
            attempts[attempt].append(stroke)
    groups = [
        group_glyphs(attempt, circle.r) for attempt in attempts.values() if any(s.undone for s in attempt)
    ]
    recognize_glyphs([glyph for group in groups for glyph in group], recognizer, circle.r)

    history = []
    erased_attempts = []
    for group in groups:
        for number in evaluate_numbers(group, circle).numbers:
            ink = [s for glyph in number.glyphs for s in glyph.strokes]
            if any(s.undone for s in ink):
                history.append(number)
                erased_attempts.append({s.order for s in ink})
    for number in numbers.numbers:
        # Оставшаяся часть стёртого числа не была написана отдельно.
        ink_orders = {s.order for glyph in number.glyphs for s in glyph.strokes}
        if not any(ink_orders <= attempt for attempt in erased_attempts):
            history.append(number)
    history.sort(key=lambda n: min((s.start_t, s.order) for g in n.glyphs for s in g.strokes))
    return [n.n for n in history]


def compute_process(
    data: ClockInput, strokes: list[Stroke], radius: float, digit_order: list[int]
) -> ProcessMetrics:
    """Метрики по всем штрихам, включая отменённые, и по `phases` / `events`."""
    m = ProcessMetrics(stroke_count=len(strokes), digit_order=digit_order)
    m.undo_count = sum(1 for e in data.events if e.type == "undo")
    m.clear_count = sum(1 for e in data.events if e.type == "clear")

    phases = {p.name: p for p in data.phases}
    ordered_phases = sorted(data.phases, key=lambda p: (p.shown_at, PHASES.index(p.name)))
    if ordered_phases and (done_at := ordered_phases[-1].done_at) is not None:
        m.total_time_s = (done_at - ordered_phases[0].shown_at) / 1000.0

    drawn = [s for s in strokes if len(s.t) > 0]
    think_ms = 0.0
    for name in PHASES:
        phase = phases.get(name)
        in_phase = sorted((s for s in drawn if s.phase == name), key=lambda s: s.start_t)
        if phase is not None:
            if phase.done_at is not None:
                setattr(m, f"{name}_time_s", (phase.done_at - phase.shown_at) / 1000.0)
            if in_phase:
                latency = max(0.0, in_phase[0].start_t - phase.shown_at) / 1000.0
                setattr(m, f"latency_{name}_s", latency)
        if not in_phase:
            continue
        prev_end = in_phase[0].end_t
        for cur in in_phase[1:]:
            gap = max(0.0, cur.start_t - prev_end)
            think_ms += gap
            if gap / 1000.0 > cfg.LONG_PAUSE_S:
                m.long_pauses += 1
            prev_end = max(prev_end, cur.end_t)

    m.ink_time_s = sum(s.end_t - s.start_t for s in drawn) / 1000.0
    m.think_time_s = think_ms / 1000.0
    if (measured_time := m.ink_time_s + m.think_time_s) > 0:
        m.think_ratio = round(m.think_time_s / measured_time, 3)
    total_len = sum(s.length for s in drawn)
    if m.ink_time_s > 0 and radius > 0:
        speed = (total_len / m.ink_time_s) / radius
        if math.isfinite(speed):
            m.mean_speed = round(speed, 3)
    m.anchoring = cfg.ANCHOR_NUMBERS.issubset(digit_order[: cfg.ANCHOR_FIRST_N])

    if m.latency_hands_s is not None and m.latency_hands_s > cfg.PROCESS_LONG_HANDS_LATENCY_S:
        m.findings.append(
            Finding("PROCESS_LONG_HANDS_LATENCY", "info", {"seconds": round(m.latency_hands_s)})
        )
    if m.total_time_s is not None and m.total_time_s > cfg.PROCESS_SLOW_TOTAL_S:
        m.findings.append(Finding("PROCESS_SLOW", "info", {"seconds": round(m.total_time_s)}))
    if m.undo_count + m.clear_count >= cfg.PROCESS_MANY_CORRECTIONS:
        m.findings.append(
            Finding("PROCESS_MANY_CORRECTIONS", "info", {"count": m.undo_count + m.clear_count})
        )
    if m.long_pauses >= cfg.PROCESS_MANY_PAUSES:
        m.findings.append(Finding("PROCESS_MANY_PAUSES", "info", {"count": m.long_pauses}))
    return m
