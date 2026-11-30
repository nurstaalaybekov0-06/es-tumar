"""Правила «стабильного снижения» (ТЗ 8.6.6) — чистые функции; день и история передаются аргументами.

R4 (острое ухудшение) — отдельное срочное правило в сигналах (ТЗ 8.24.4), здесь его нет.
"""

from __future__ import annotations

import math
import statistics
import uuid
from collections.abc import Collection
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Literal

from app.services.clock.config import EDUCATION_MIN_YEARS
from app.services.index.baseline import Baseline, Observation

# --- пороги (калибровать на данных, Приложение Б) ---
R1_WEEKLY_THRESHOLD = 90.0
R1_WEEKS = 3
WEEK_MIN_DAYS = 3  # недельное среднее — при ≥ 3 днях с данными
R2_WINDOW_DAYS = 42
R2_MIN_POINTS = 12
R2_SLOPE = -0.25  # пунктов в день
R2_LAST_WEEK_BELOW = 95.0
R3_DROP = 2.0
R3_CONSECUTIVE = 2
R3_ABSOLUTE_MAX = 6
R5_DROP = 2.0
SPAM_DAYS = 14

AlertKind = Literal["decline", "clock_drop"]


@dataclass(frozen=True)
class RuleHit:
    kind: AlertKind
    rule: Literal["R1", "R2", "R3", "R5"]
    payload: dict[str, object] = field(default_factory=dict)
    severity: Literal["warning"] = "warning"
    result_id: uuid.UUID | None = None


def weekly_mean(snapshots: dict[date, float | None], end: date) -> float | None:
    """Среднее дневных снимков за [end−6, end]; None, если дней с данными меньше 3."""
    values = [v for d, v in snapshots.items() if end - timedelta(days=6) <= d <= end and v is not None]
    return statistics.fmean(values) if len(values) >= WEEK_MIN_DAYS else None


def rule_r1(day: date, snapshots: dict[date, float | None]) -> RuleHit | None:
    weeks = [weekly_mean(snapshots, day - timedelta(days=7 * k)) for k in range(R1_WEEKS)]
    if all(w is not None and w < R1_WEEKLY_THRESHOLD for w in weeks):
        return RuleHit("decline", "R1", {"weekly_means": [round(w, 1) for w in weeks if w is not None]})
    return None


def _slope(points: list[tuple[int, float]]) -> float:
    # Целочисленные веса для дней сохраняют точную границу −0.25 на целых снимках индекса.
    n = len(points)
    sum_x = sum(x for x, _ in points)
    covariance = math.fsum((n * x - sum_x) * y for x, y in points)
    variance = n * sum(x * x for x, _ in points) - sum_x * sum_x
    return covariance / variance


def rule_r2(day: date, snapshots: dict[date, float | None]) -> RuleHit | None:
    start = day - timedelta(days=R2_WINDOW_DAYS - 1)
    points = [((d - start).days, v) for d, v in snapshots.items() if start <= d <= day and v is not None]
    if len(points) < R2_MIN_POINTS:
        return None
    slope = _slope(points)
    last_week = weekly_mean(snapshots, day)
    if slope < R2_SLOPE and last_week is not None and last_week < R2_LAST_WEEK_BELOW:
        return RuleHit("decline", "R2", {"slope_per_day": round(slope, 3), "last_week": round(last_week, 1)})
    return None


def rule_r3(
    clock: list[Observation],
    baseline: Baseline | None,
    *,
    education_years: int | None,
    reads_writes: bool | None,
) -> RuleHit | None:
    """Опирается на всю историю проверок, включая первые тесты, из которых собрана норма."""
    if not clock:
        return None
    tests = sorted(clock, key=lambda o: o.day)
    last = tests[-1]
    payload = {"total": int(last.value)}
    if baseline is not None and baseline.status == "frozen" and len(tests) >= baseline.n + R3_CONSECUTIVE:
        if all(baseline.mean - t.value >= R3_DROP for t in tests[-R3_CONSECUTIVE:]):
            return RuleHit(
                "clock_drop", "R3", {**payload, "baseline": round(baseline.mean, 1)}, result_id=last.result_id
            )
    if (
        education_years is not None
        and education_years >= EDUCATION_MIN_YEARS
        and reads_writes is not False
        and last.value <= R3_ABSOLUTE_MAX
    ):
        return RuleHit("clock_drop", "R3", payload, result_id=last.result_id)
    return None


def rule_r5(orientation: list[Observation], baseline: Baseline | None) -> RuleHit | None:
    if baseline is None or baseline.status != "frozen" or len(orientation) <= baseline.n:
        return None
    last = sorted(orientation, key=lambda o: o.day)[-1]
    if baseline.mean - last.value >= R5_DROP:
        return RuleHit(
            "decline", "R5", {"topic": "orientation", "score": int(last.value)}, result_id=last.result_id
        )
    return None


def suppress_spam(hits: list[RuleHit], day: date, recent_alerts: list[tuple[str, date]]) -> list[RuleHit]:
    """Не больше одной тревоги каждого вида за 14 дней (и одной на вид за раз)."""
    out: list[RuleHit] = []
    seen: set[str] = set()
    for hit in hits:
        recent = any(kind == hit.kind and abs((day - d).days) < SPAM_DAYS for kind, d in recent_alerts)
        if recent or hit.kind in seen:
            continue
        seen.add(hit.kind)
        out.append(hit)
    return out


def evaluate_rules(
    day: date,
    snapshots: dict[date, float | None],
    *,
    clock: list[Observation],
    clock_baseline: Baseline | None,
    orientation: list[Observation],
    orientation_baseline: Baseline | None,
    education_years: int | None,
    reads_writes: bool | None,
    recent_alerts: list[tuple[str, date]],
    alerted_results: Collection[tuple[str, str]] = (),
) -> list[RuleHit]:
    hits = [
        h
        for h in (
            # У R5 своя формулировка, даже если одновременно сработало правило по индексу.
            rule_r5(orientation, orientation_baseline),
            rule_r1(day, snapshots),
            rule_r2(day, snapshots),
            rule_r3(clock, clock_baseline, education_years=education_years, reads_writes=reads_writes),
        )
        if h is not None and (h.result_id is None or (h.kind, str(h.result_id)) not in alerted_results)
    ]
    return suppress_spam(hits, day, recent_alerts)
