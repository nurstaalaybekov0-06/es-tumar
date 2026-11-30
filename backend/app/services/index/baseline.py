"""Личная норма (ТЗ 8.6.3) — чистые функции над наблюдениями, известными к дате."""

from __future__ import annotations

import statistics
import uuid
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Literal

from app.services.index import registry as reg
from app.services.index.registry import Metric


@dataclass(frozen=True)
class Observation:
    day: date  # местный день результата
    value: float
    result_id: uuid.UUID | None = None


@dataclass(frozen=True)
class Baseline:
    mean: float
    sd: float
    n: int
    status: Literal["provisional", "frozen"]
    frozen_on: date | None = None


def _daily(metric: Metric, obs: list[Observation]) -> Baseline | None:
    """Без первых 2 дней, в пределах первых 21 дня.

    Если наблюдений < 5 — окно продлевается, пока их не станет 5, но не дольше 60 дней.
    """
    if not obs:
        return None
    start = obs[0].day
    usable = [o for o in obs if o.day >= start + timedelta(days=reg.DAILY_WARMUP_DAYS)]
    usable = [o for o in usable if o.day < start + timedelta(days=reg.DAILY_MAX_WINDOW_DAYS)]
    window = [o for o in usable if o.day < start + timedelta(days=reg.DAILY_WINDOW_DAYS)]
    if len(window) < reg.DAILY_MIN_OBS:
        window = usable[: reg.DAILY_MIN_OBS]
    if len(window) < reg.DAILY_MIN_OBS:
        return None
    values = [o.value for o in window]
    sd = max(statistics.stdev(values), metric.sd_value)
    mean = statistics.fmean(values)
    return Baseline(mean=mean, sd=sd, n=len(values), status="frozen", frozen_on=window[-1].day)


def _monthly(metric: Metric, obs: list[Observation]) -> Baseline | None:
    """Среднее первых 2 тестов: после первого — предварительная, после второго — заморожена."""
    first = obs[: reg.MONTHLY_BASELINE_TESTS]
    if not first:
        return None
    mean = statistics.fmean(o.value for o in first)
    sd = metric.sd_value * abs(mean) if metric.sd_kind == "relative" else metric.sd_value
    sd = max(sd, 1e-9)
    if len(first) < reg.MONTHLY_BASELINE_TESTS:
        return Baseline(mean=mean, sd=sd, n=len(first), status="provisional")
    return Baseline(mean=mean, sd=sd, n=len(first), status="frozen", frozen_on=first[-1].day)


def baseline_for(metric: Metric, observations: list[Observation], *, as_of: date) -> Baseline | None:
    """Норма метрики по наблюдениям, известным к дню `as_of` (отсортировать не обязательно)."""
    obs = sorted((o for o in observations if o.day <= as_of), key=lambda o: o.day)
    return _daily(metric, obs) if metric.norm == "daily" else _monthly(metric, obs)
