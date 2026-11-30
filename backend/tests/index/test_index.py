"""Задача 3.2: реестр, личная норма, ежедневный снимок (ТЗ 8.6.2–8.6.5, 15.2 «Индекс»)."""

from __future__ import annotations

import math
from datetime import date, timedelta

import pytest

from app.services.index.baseline import Observation, baseline_for
from app.services.index.compute import compute_snapshot, domain_label, index_label
from app.services.index.registry import DOMAINS, REGISTRY

D0 = date(2026, 6, 1)


def daily(values: list[float], start: date = D0, step: int = 1) -> list[Observation]:
    return [Observation(start + timedelta(days=i * step), v) for i, v in enumerate(values)]


def test_registry_matches_tz_table() -> None:
    assert len(REGISTRY) == 14
    assert {m.domain for m in REGISTRY.values()} == set(DOMAINS)
    assert REGISTRY["seq_rt_log"].direction == -1 and REGISTRY["seq_span"].direction == +1
    assert REGISTRY["clock_total"].norm == "monthly" and REGISTRY["clock_total"].sd_value == 1.5
    assert REGISTRY["speech_wpm"].sd_kind == "relative"


# --- норма -------------------------------------------------------------------------------------


def test_daily_baseline_not_ready_with_fewer_than_5_or_before_day_3() -> None:
    metric = REGISTRY["seq_span"]
    obs = daily([5, 5, 6, 5, 6, 5, 6])
    # первые 2 дня — привыкание: к дню 2 (индексы 0..2) пригодно лишь одно наблюдение
    assert baseline_for(metric, obs, as_of=D0 + timedelta(days=2)) is None
    assert baseline_for(metric, obs, as_of=D0 + timedelta(days=5)) is None  # 4 пригодных
    ready = baseline_for(metric, obs, as_of=D0 + timedelta(days=6))
    assert ready is not None and ready.n == 5 and ready.status == "frozen"
    assert ready.mean == pytest.approx((6 + 5 + 6 + 5 + 6) / 5)


def test_daily_baseline_uses_first_21_days_and_freezes() -> None:
    metric = REGISTRY["seq_span"]
    early = daily([5] * 21)
    late = daily([2] * 30, start=D0 + timedelta(days=21))
    b = baseline_for(metric, early + late, as_of=D0 + timedelta(days=50))
    assert b is not None and b.mean == pytest.approx(5) and b.n == 19  # 21 день без первых 2
    assert b.sd == pytest.approx(0.5)  # нижняя граница SD


def test_daily_window_extends_until_5_but_not_beyond_60_days() -> None:
    metric = REGISTRY["trail_duration_log"]
    sparse = daily([10.6, 10.7, 10.6, 10.5, 10.7, 10.6], step=9)  # дни 0, 9, 18, 27, 36, 45
    b = baseline_for(metric, sparse, as_of=D0 + timedelta(days=50))
    assert b is not None and b.n == 5  # день 0 — привыкание; окно продлено до 5 наблюдений
    too_sparse = daily([10.6, 10.7, 10.6, 10.5, 10.7, 10.6], step=15)  # пятое пригодное — на 75-й день
    assert baseline_for(metric, too_sparse, as_of=D0 + timedelta(days=100)) is None


def test_monthly_baseline_provisional_then_frozen() -> None:
    metric = REGISTRY["clock_total"]
    first = [Observation(D0, 10)]
    b1 = baseline_for(metric, first, as_of=D0)
    assert b1 is not None and b1.status == "provisional" and b1.sd == 1.5
    b2 = baseline_for(
        metric, [*first, Observation(D0 + timedelta(days=29), 9)], as_of=D0 + timedelta(days=40)
    )
    assert b2 is not None and b2.status == "frozen" and b2.mean == pytest.approx(9.5)
    wpm_obs = [Observation(D0, 100), Observation(D0 + timedelta(days=30), 110)]
    wpm = baseline_for(REGISTRY["speech_wpm"], wpm_obs, as_of=D0 + timedelta(days=31))
    assert wpm is not None and wpm.sd == pytest.approx(0.15 * 105)


# --- снимок ------------------------------------------------------------------------------------


def stable_history(days: int = 30) -> dict[str, list[Observation]]:
    return {
        "seq_span": daily([5, 6] * (days // 2)),
        "seq_rt_log": daily([math.log(800), math.log(820)] * (days // 2)),
        "clock_total": [Observation(D0, 10), Observation(D0 + timedelta(days=20), 10)],
    }


def test_index_100_at_personal_norm() -> None:
    snap = compute_snapshot(D0 + timedelta(days=29), stable_history())
    assert snap.baseline_ready and snap.value is not None
    assert 95 <= snap.value <= 105
    assert set(snap.domains) == {"memory", "speed", "visuospatial"}


def test_minus_direction_metric_sign() -> None:
    hist = stable_history()
    slow = [Observation(D0 + timedelta(days=30 + i), math.log(1200)) for i in range(7)]
    hist["seq_rt_log"] = hist["seq_rt_log"] + slow
    snap = compute_snapshot(D0 + timedelta(days=36), hist)
    assert snap.metrics_used["seq_rt_log"]["z"] < 0  # медленнее нормы → ниже
    assert snap.domains["speed"]["z"] < 0


def test_z_is_clipped_and_value_clamped() -> None:
    hist = stable_history()
    hist["seq_span"] = hist["seq_span"] + daily([0] * 7, start=D0 + timedelta(days=30))
    hist["seq_rt_log"] = hist["seq_rt_log"] + daily([math.log(50_000)] * 7, start=D0 + timedelta(days=30))
    hist["clock_total"] = [*hist["clock_total"], Observation(D0 + timedelta(days=36), 0)]
    snap = compute_snapshot(D0 + timedelta(days=36), hist)
    assert all(abs(m["z"]) <= 3 for m in snap.metrics_used.values())
    assert snap.value == 70  # все домены на −3 SD → 100 − 30


def test_monthly_metric_carried_forward_at_most_35_days() -> None:
    hist = stable_history()
    day_ok = D0 + timedelta(days=20 + 35)
    day_stale = D0 + timedelta(days=20 + 36)
    hist["seq_span"] = daily([5, 6] * 40)
    hist["seq_rt_log"] = daily([math.log(800), math.log(820)] * 40)
    assert "clock_total" in compute_snapshot(day_ok, hist).metrics_used
    assert "clock_total" not in compute_snapshot(day_stale, hist).metrics_used


def test_index_requires_two_domains() -> None:
    only_memory = {"seq_span": daily([5, 6] * 15), "pairs_efficiency": daily([0.7, 0.75] * 15)}
    snap = compute_snapshot(D0 + timedelta(days=29), only_memory)
    assert snap.value is None and not snap.baseline_ready
    assert "memory" in snap.domains


def test_labels() -> None:
    assert domain_label(-0.4) == "normal"
    assert domain_label(-0.5) == "normal"
    assert domain_label(-1.0) == "slightly_below"
    assert domain_label(-1.5) == "slightly_below"
    assert domain_label(-1.6) == "notably_below"
    assert index_label(95) == "green" and index_label(90) == "yellow" and index_label(84) == "orange"
