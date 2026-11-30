"""Правила «стабильного снижения» (ТЗ 8.6.6) — чистые функции; день и история передаются аргументами.

R4 (острое ухудшение) — отдельное срочное правило в сигналах (ТЗ 8.24.4), здесь его нет.
"""

from __future__ import annotations

import statistics
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Literal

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
EDUCATION_MIN_YEARS = 5

AlertKind = Literal["decline", "clock_drop"]


@dataclass(frozen=True)
class RuleHit:
    kind: AlertKind
    rule: Literal["R1", "R2", "R3", "R5"]
    payload: dict[str, object] = field(default_factory=dict)
    severity: Literal["warning"] = "warning"


def weekly_mean(snapshots: dict[date, float | None], end: date) -> float | None:
    """Среднее дневных снимков за [end−6, end]; None, если дней с данными меньше 3."""
    values = [v for d, v in snapshots.items() if end - timedelta(days=6) <= d <= end and v is not None]
    return statistics.fmean(values) if len(values) >= WEEK_MIN_DAYS else None


def rule_r1(day: date, snapshots: dict[date, float | None]) -> RuleHit | None:
    weeks = [weekly_mean(snapshots, day - timedelta(days=7 * k)) for k in range(R1_WEEKS)]
    if all(w is not None and w < R1_WEEKLY_THRESHOLD for w in weeks):
        return RuleHit("decline", "R1", {"weekly_means": [round(w, 1) for w in weeks if w is not None]})
    return None


def _slope(points: list[tuple[float, float]]) -> float:
    xs, ys = [p[0] for p in points], [p[1] for p in points]
    mx, my = statistics.fmean(xs), statistics.fmean(ys)
    den = sum((x - mx) ** 2 for x in xs)
    return 0.0 if den == 0 else sum((x - mx) * (y - my) for x, y in points) / den


def rule_r2(day: date, snapshots: dict[date, float | None]) -> RuleHit | None:
    start = day - timedelta(days=R2_WINDOW_DAYS - 1)
    points = [
        (float((d - start).days), v) for d, v in snapshots.items() if start <= d <= day and v is not None
    ]
    if len(points) < R2_MIN_POINTS:
        return None
    slope = _slope(points)
    last_week = weekly_mean(snapshots, day)
    if slope < R2_SLOPE and last_week is not None and last_week < R2_LAST_WEEK_BELOW:
        return RuleHit("decline", "R2", {"slope_per_day": round(slope, 3), "last_week": round(last_week, 1)})
    return None


def low_education(education_years: int | None, reads_writes: bool | None) -> bool:
    return (education_years is not None and education_years < EDUCATION_MIN_YEARS) or reads_writes is False


def rule_r3(
    clock: list[Observation],
    baseline: Baseline | None,
    *,
    education_years: int | None,
    reads_writes: bool | None,
) -> RuleHit | None:
    """Часы: падение ≥ 2 от нормы в двух проверках подряд или в последней проверке total ≤ 6.

    Абсолютный порог не применяется при образовании < 5 лет (ТЗ 8.1.8) — только падение от личной нормы.
    """
    if not clock:
        return None
    tests = sorted(clock, key=lambda o: o.day)
    last = tests[-1]
    if baseline is not None and baseline.status == "frozen" and len(tests) >= R3_CONSECUTIVE:
        recent = tests[-R3_CONSECUTIVE:]
        if all(baseline.mean - t.value >= R3_DROP for t in recent):
            payload = {"total": int(last.value), "baseline": round(baseline.mean, 1)}
            return RuleHit("clock_drop", "R3", payload)
    if not low_education(education_years, reads_writes) and last.value <= R3_ABSOLUTE_MAX:
        return RuleHit("clock_drop", "R3", {"total": int(last.value)})
    return None


def rule_r5(orientation: list[Observation], baseline: Baseline | None) -> RuleHit | None:
    if not orientation or baseline is None or baseline.status != "frozen":
        return None
    last = max(orientation, key=lambda o: o.day)
    if baseline.mean - last.value >= R5_DROP:
        return RuleHit("decline", "R5", {"topic": "orientation", "score": int(last.value)})
    return None


def suppress_spam(hits: list[RuleHit], day: date, recent_alerts: list[tuple[str, date]]) -> list[RuleHit]:
    """Не больше одной тревоги каждого вида за 14 дней (и одной на вид за раз)."""
    out: list[RuleHit] = []
    seen: set[str] = set()
    for hit in hits:
        recent = any(kind == hit.kind and (day - d).days < SPAM_DAYS for kind, d in recent_alerts)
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
) -> list[RuleHit]:
    hits = [
        h
        for h in (
            rule_r1(day, snapshots),
            rule_r2(day, snapshots),
            rule_r3(clock, clock_baseline, education_years=education_years, reads_writes=reads_writes),
            rule_r5(orientation, orientation_baseline),
        )
        if h is not None
    ]
    return suppress_spam(hits, day, recent_alerts)
