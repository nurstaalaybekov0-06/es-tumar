"""Метрики процесса рисования (ТЗ 8.1.5). На балл не влияют — только информативные находки."""

from __future__ import annotations

import itertools
from dataclasses import dataclass, field

from app.services.clock import config as cfg
from app.services.clock.types import PHASES, ClockInput, Finding, Stroke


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


def _sec(ms: float) -> float:
    return round(ms / 1000.0, 2)


def compute_process(
    data: ClockInput, strokes: list[Stroke], radius: float, digit_order: list[int]
) -> ProcessMetrics:
    """Метрики по всем штрихам, включая отменённые, и по `phases` / `events`."""
    m = ProcessMetrics(stroke_count=len(strokes), digit_order=digit_order)
    m.undo_count = sum(1 for e in data.events if e.type == "undo")
    m.clear_count = sum(1 for e in data.events if e.type == "clear")

    phases = {p.name: p for p in data.phases}
    shown = [p.shown_at for p in data.phases]
    done = [p.done_at for p in data.phases if p.done_at is not None]
    if shown and done:
        m.total_time_s = _sec(max(done) - min(shown))

    drawn = [s for s in strokes if len(s.t) > 0]
    for name in PHASES:
        phase = phases.get(name)
        if phase is None:
            continue
        if phase.done_at is not None:
            setattr(m, f"{name}_time_s", _sec(phase.done_at - phase.shown_at))
        in_phase = sorted((s for s in drawn if s.phase == name), key=lambda s: s.start_t)
        if in_phase:
            setattr(m, f"latency_{name}_s", _sec(max(0.0, in_phase[0].start_t - phase.shown_at)))
        for prev, cur in itertools.pairwise(in_phase):
            gap = max(0.0, cur.start_t - prev.end_t)
            m.think_time_s += gap / 1000.0
            if gap / 1000.0 > cfg.LONG_PAUSE_S:
                m.long_pauses += 1

    m.ink_time_s = round(sum(max(0.0, s.end_t - s.start_t) for s in drawn) / 1000.0, 2)
    m.think_time_s = round(m.think_time_s, 2)
    if m.ink_time_s + m.think_time_s > 0:
        m.think_ratio = round(m.think_time_s / (m.think_time_s + m.ink_time_s), 3)
    total_len = sum(s.length for s in drawn)
    if m.ink_time_s > 0 and radius > 0:
        m.mean_speed = round(total_len / radius / m.ink_time_s, 3)
    m.anchoring = any(n in cfg.ANCHOR_NUMBERS for n in digit_order[: cfg.ANCHOR_FIRST_N])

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
