"""Ежедневный снимок индекса (ТЗ 8.6.4–8.6.5) — чистая функция от наблюдений и дня."""

from __future__ import annotations

import math
import statistics
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Literal

from app.services.index import registry as reg
from app.services.index.baseline import Baseline, Observation, baseline_for
from app.services.index.registry import REGISTRY, Domain, NormKind

DomainLabel = Literal["normal", "slightly_below", "notably_below"]
IndexLabel = Literal["green", "yellow", "orange"]


@dataclass(frozen=True)
class MetricZ:
    z: float
    value: float
    baseline_mean: float
    baseline_sd: float


@dataclass
class Snapshot:
    day: date
    value: int | None
    baseline_ready: bool
    domains: dict[str, dict[str, object]] = field(default_factory=dict)
    metrics_used: dict[str, dict[str, float]] = field(default_factory=dict)
    baselines: dict[str, Baseline] = field(default_factory=dict)


def domain_label(z: float) -> DomainLabel:
    if z >= reg.DOMAIN_NORMAL_Z:
        return "normal"
    if z >= reg.DOMAIN_NOTABLE_Z:
        return "slightly_below"
    return "notably_below"


def index_label(value: float) -> IndexLabel:
    if value >= reg.INDEX_GREEN_MIN:
        return "green"
    if value >= reg.INDEX_YELLOW_MIN:
        return "yellow"
    return "orange"


def _clip(z: float) -> float:
    return max(-reg.Z_CLIP, min(reg.Z_CLIP, z))


def _current_value(norm: NormKind, obs: list[Observation], day: date) -> float | None:
    if norm == "daily":
        lo = day - timedelta(days=reg.DAILY_MEDIAN_DAYS - 1)
        window = [o.value for o in obs if lo <= o.day <= day]
        return statistics.median(window) if window else None
    # Хранилище передаёт результаты одного дня в порядке прохождения тестов.
    last = max((o for o in reversed(obs) if o.day <= day), key=lambda o: o.day, default=None)
    if last is None:
        return None
    return last.value if (day - last.day).days <= reg.MONTHLY_CARRY_DAYS else None


def _index_value(z_index: float) -> int:
    rounded = math.floor(100 + reg.INDEX_POINTS_PER_SD * z_index + 0.5)
    return max(reg.INDEX_MIN, min(reg.INDEX_MAX, rounded))


def compute_snapshot(day: date, observations: dict[str, list[Observation]]) -> Snapshot:
    """Индекс за день D: z метрик к личной норме → среднее по доменам → среднее доменов → 100 + 10·z."""
    snap = Snapshot(day=day, value=None, baseline_ready=False)
    by_domain: dict[Domain, list[float]] = {}
    for key, metric in REGISTRY.items():
        obs = observations.get(key, [])
        baseline = baseline_for(metric, obs, as_of=day)
        if baseline is None:
            continue
        snap.baselines[key] = baseline
        if metric.norm == "monthly" and baseline.status != "frozen":
            continue
        current = _current_value(metric.norm, obs, day)
        if current is None:
            continue
        z = _clip(metric.direction * (current - baseline.mean) / baseline.sd)
        snap.metrics_used[key] = {
            "z": round(z, 3),
            "value": round(current, 4),
            "mean": round(baseline.mean, 4),
        }
        by_domain.setdefault(metric.domain, []).append(z)

    domain_z = {d: statistics.fmean(zs) for d, zs in by_domain.items()}
    snap.domains = {d: {"z": round(z, 3), "label": domain_label(z)} for d, z in domain_z.items()}
    if len(domain_z) >= reg.MIN_DOMAINS:
        snap.value = _index_value(statistics.fmean(domain_z.values()))
        snap.baseline_ready = True
    return snap
