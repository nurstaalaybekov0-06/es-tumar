"""Задача 3.2: реестр, личная норма, ежедневный снимок (ТЗ 8.6.2–8.6.5, 15.2 «Индекс»)."""

from __future__ import annotations

import math
from datetime import date, timedelta

import pytest

from app.services.index.baseline import Observation, baseline_for
from app.services.index.compute import _index_value, compute_snapshot, domain_label, index_label
from app.services.index.registry import DOMAINS, REGISTRY

D0 = date(2026, 6, 1)


def daily(values: list[float], start: date = D0, step: int = 1) -> list[Observation]:
    return [Observation(start + timedelta(days=i * step), v) for i, v in enumerate(values)]


def test_registry_matches_tz_table() -> None:
    assert {m.domain for m in REGISTRY.values()} == set(DOMAINS)
    assert {k: (m.domain, m.direction, m.norm, m.sd_kind, m.sd_value) for k, m in REGISTRY.items()} == {
        "seq_span": ("memory", 1, "daily", "floor", 0.5),
        "pairs_efficiency": ("memory", 1, "daily", "floor", 0.05),
        "recall_hits": ("memory", 1, "monthly", "fixed", 0.7),
        "seq_rt_log": ("speed", -1, "daily", "floor", 0.05),
        "pairs_duration_log": ("speed", -1, "daily", "floor", 0.05),
        "trail_duration_log": ("speed", -1, "daily", "floor", 0.05),
        "clock_total": ("visuospatial", 1, "monthly", "fixed", 1.5),
        "clock_time_log": ("speed", -1, "monthly", "fixed", 0.15),
        "speech_info_units": ("language", 1, "monthly", "fixed", 1.5),
        "speech_wpm": ("language", 1, "monthly", "relative", 0.15),
        "speech_long_pauses_pm": ("language", -1, "monthly", "fixed", 1.0),
        "speech_mattr": ("language", 1, "monthly", "fixed", 0.05),
        "orientation_score": ("memory", 1, "monthly", "fixed", 0.7),
        "fluency_animals": ("language", 1, "monthly", "fixed", 3.0),
    }


# --- норма -------------------------------------------------------------------------------------


def test_daily_baseline_not_ready_with_fewer_than_5_or_before_day_3() -> None:
    metric = REGISTRY["seq_span"]
    obs = daily([9, 8, 4, 5, 5, 5, 6])
    # первые 2 дня — привыкание: к дню 2 (индексы 0..2) пригодно лишь одно наблюдение
    assert baseline_for(metric, obs, as_of=D0 + timedelta(days=1)) is None
    assert baseline_for(metric, obs, as_of=D0 + timedelta(days=2)) is None
    assert baseline_for(metric, obs, as_of=D0 + timedelta(days=5)) is None  # 4 пригодных
    ready = baseline_for(metric, obs, as_of=D0 + timedelta(days=6))
    assert ready is not None and ready.n == 5 and ready.status == "provisional"
    assert ready.frozen_on is None and ready.mean == 5
    assert ready.sd == pytest.approx(math.sqrt(0.5))  # выборочное SD (n − 1)


def test_daily_baseline_uses_first_21_days_and_freezes() -> None:
    metric = REGISTRY["seq_span"]
    early = daily([5] * 20 + [6])
    late = daily([2] * 30, start=D0 + timedelta(days=21))
    before = baseline_for(metric, early, as_of=D0 + timedelta(days=19))
    assert before is not None and (before.status, before.frozen_on, before.n, before.mean) == (
        "provisional",
        None,
        18,
        5,
    )
    end = D0 + timedelta(days=20)
    frozen = baseline_for(metric, early + late, as_of=end)
    assert frozen is not None and (frozen.status, frozen.frozen_on, frozen.n) == ("frozen", end, 19)
    assert frozen.mean == pytest.approx(5 + 1 / 19)
    assert frozen.sd == pytest.approx(0.5)  # нижняя граница SD
    assert baseline_for(metric, early + late, as_of=D0 + timedelta(days=50)) == frozen
    # На 21-й день замораживается и норма без результата в этот день.
    prev_day_only = baseline_for(metric, early[:-1], as_of=end)
    assert prev_day_only is not None and prev_day_only.frozen_on == end


def test_daily_window_extends_until_5_but_not_beyond_60_days() -> None:
    metric = REGISTRY["trail_duration_log"]
    sparse = daily([10.6, 10.7, 10.6, 10.5, 10.7, 10.6], step=9)  # дни 0, 9, 18, 27, 36, 45
    assert baseline_for(metric, sparse, as_of=D0 + timedelta(days=44)) is None
    b = baseline_for(metric, sparse, as_of=D0 + timedelta(days=50))
    assert b is not None and b.n == 5 and b.status == "frozen"
    assert b.frozen_on == D0 + timedelta(days=45)
    too_sparse = daily([10.6, 10.7, 10.6, 10.5, 10.7, 10.6], step=15)  # пятое пригодное — на 75-й день
    assert baseline_for(metric, too_sparse, as_of=D0 + timedelta(days=100)) is None


@pytest.mark.parametrize(("offset", "ready"), [(59, True), (60, False)])
def test_daily_extended_window_includes_60th_day_only(offset: int, ready: bool) -> None:
    last = D0 + timedelta(days=offset)
    observations = [Observation(D0 + timedelta(days=d), 5) for d in (0, 2, 10, 20, 58, offset)]
    baseline = baseline_for(REGISTRY["seq_span"], observations, as_of=last)
    assert (baseline is not None) == ready
    if baseline is not None:
        assert (baseline.n, baseline.status, baseline.frozen_on) == (5, "frozen", last)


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


def test_index_uses_ready_daily_provisional_and_waits_for_second_monthly_test() -> None:
    history = stable_history()
    history["seq_span"] = daily([5] * 7)
    history["seq_rt_log"] = daily([math.log(800)] * 7)
    assert compute_snapshot(D0 + timedelta(days=5), history).value is None
    snap = compute_snapshot(D0 + timedelta(days=6), history)
    assert snap.baseline_ready and snap.value == 100
    assert set(snap.metrics_used) == {"seq_span", "seq_rt_log"}
    assert snap.baselines["clock_total"].status == "provisional"
    assert all(b.status == "provisional" for b in snap.baselines.values())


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


@pytest.mark.parametrize("z", [-4.0, -3.0, 3.0, 4.0])
def test_snapshot_z_clip_at_both_boundaries(z: float) -> None:
    last = D0 + timedelta(days=50)
    observations = [
        Observation(D0, 6),
        Observation(D0 + timedelta(days=30), 6),
        Observation(last, 6 + 1.5 * z),
    ]
    snap = compute_snapshot(last, {"clock_total": observations, "speech_info_units": observations})
    expected = 3 if z > 0 else -3
    assert snap.metrics_used["clock_total"]["z"] == expected
    assert snap.metrics_used["speech_info_units"]["z"] == expected
    assert snap.value == 100 + 10 * expected


@pytest.mark.parametrize(("z", "expected"), [(-7, 40), (-6, 40), (3, 130), (4, 130)])
def test_index_clamp_boundaries(z: float, expected: int) -> None:
    # Нижняя граница 40 проверяется отдельно: при обрезке метрик до −3 итог не ниже 70.
    assert _index_value(z) == expected


def test_daily_median_uses_inclusive_seven_days_and_even_weights_by_domain() -> None:
    day = D0 + timedelta(days=40)
    history = {
        "seq_span": [
            *daily([5] * 21),
            Observation(day - timedelta(days=7), 1),
            Observation(day - timedelta(days=6), 5),
            Observation(day, 6),
            Observation(day + timedelta(days=1), 9),
        ],
        "pairs_efficiency": [*daily([0.75] * 21), Observation(day, 0.9)],
        "clock_total": [Observation(D0, 6), Observation(D0 + timedelta(days=30), 6)],
    }
    snap = compute_snapshot(day, history)
    assert snap.metrics_used["seq_span"]["value"] == 5.5
    assert snap.domains["memory"]["z"] == 2
    assert snap.domains["visuospatial"]["z"] == 0
    assert snap.value == 110


def test_monthly_metric_carried_forward_at_most_35_days() -> None:
    hist = stable_history()
    day_ok = D0 + timedelta(days=20 + 35)
    day_stale = D0 + timedelta(days=20 + 36)
    hist["seq_span"] = daily([5, 6] * 40)
    hist["seq_rt_log"] = daily([math.log(800), math.log(820)] * 40)
    assert "clock_total" in compute_snapshot(day_ok, hist).metrics_used
    assert "clock_total" not in compute_snapshot(day_stale, hist).metrics_used


def test_monthly_uses_last_test_when_several_share_a_local_day() -> None:
    hist = stable_history()
    day = D0 + timedelta(days=25)
    hist["clock_total"] += [Observation(day, 9), Observation(day, 7)]
    snap = compute_snapshot(day, hist)
    assert snap.metrics_used["clock_total"]["value"] == 7
    assert snap.baselines["clock_total"].mean == 10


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
