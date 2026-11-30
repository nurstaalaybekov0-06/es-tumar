"""Задача 3.3: правила снижения R1, R2, R3, R5 и защита от спама (ТЗ 8.6.6, 15.2 «Индекс»)."""

from __future__ import annotations

import random
from datetime import date, timedelta

import pytest

from app.i18n.alerts import ALERT_TEXTS, alert_text
from app.services.index.baseline import Baseline, Observation, baseline_for
from app.services.index.registry import REGISTRY
from app.services.index.rules import evaluate_rules, rule_r1, rule_r2, rule_r3, rule_r5, suppress_spam

DAY = date(2026, 11, 30)
CLOCK_NORM = Baseline(mean=10.0, sd=1.5, n=2, status="frozen")
ORIENT_NORM = Baseline(mean=5.0, sd=0.7, n=2, status="frozen")


def series(values: list[float], end: date = DAY) -> dict[date, float | None]:
    return {end - timedelta(days=len(values) - 1 - i): v for i, v in enumerate(values)}


def stable(days: int = 90, seed: int = 1) -> dict[date, float | None]:
    rnd = random.Random(seed)  # noqa: S311 — синтетические данные теста, не криптография
    return series([100 + rnd.gauss(0, 3) for _ in range(days)])


def declining(days: int = 90) -> dict[date, float | None]:
    # 55 дней около нормы, затем линейное снижение до ~80 (как в демо-данных, ТЗ 8.13)
    values = [100.0] * 55 + [100 - 20 * (i + 1) / 35 for i in range(35)]
    return series(values[-days:])


def run(snapshots, *, day: date = DAY, **over):
    kw = {"clock": [], "clock_baseline": None, "orientation": [], "orientation_baseline": None,
          "education_years": 10, "reads_writes": True, "recent_alerts": []}  # fmt: skip
    kw.update(over)
    return evaluate_rules(day, snapshots, **kw)


@pytest.mark.parametrize("seed", range(5))
def test_stable_90_days_no_alerts(seed: int) -> None:
    clock = [Observation(DAY - timedelta(days=d), 10) for d in (88, 59, 30, 1)]
    orient = [Observation(DAY - timedelta(days=d), 5) for d in (88, 59, 30, 1)]
    hits = run(
        stable(seed=seed),
        clock=clock,
        clock_baseline=CLOCK_NORM,
        orientation=orient,
        orientation_baseline=ORIENT_NORM,
    )
    assert hits == []
    snapshots = stable(seed=seed)
    for day in snapshots:
        assert run(snapshots, day=day) == []


def test_decline_triggers_r1_and_r2_but_one_alert() -> None:
    snaps = declining()
    assert rule_r2(DAY, snaps) is not None
    r1 = rule_r1(DAY, snaps)
    assert r1 is not None and all(w < 90 for w in r1.payload["weekly_means"])
    hits = run(snaps)
    assert [h.kind for h in hits] == ["decline"]  # одна тревога вида decline, хоть сработали и R1, и R2


def test_r1_needs_three_weeks_and_three_days_per_week() -> None:
    two_weeks_low = series([100.0] * 7 + [85.0] * 14)
    assert rule_r1(DAY, two_weeks_low) is None
    sparse = {d: (85.0 if i % 4 == 0 else None) for i, d in enumerate(series([0] * 21))}
    assert rule_r1(DAY, sparse) is None  # меньше 3 дней с данными в неделе


def test_r1_includes_both_ends_of_each_week_and_excludes_mean_of_90() -> None:
    snaps = {DAY - timedelta(days=i): 89.0 for i in (0, 3, 6, 7, 10, 13, 14, 17, 20)}
    assert rule_r1(DAY, snaps) is not None
    snaps[DAY] = 92.0
    assert rule_r1(DAY, snaps) is None  # (92 + 89 + 89) / 3 = 90
    snaps[DAY] = 89.0
    snaps[DAY - timedelta(days=21)] = snaps.pop(DAY - timedelta(days=20))
    assert rule_r1(DAY, snaps) is None


def test_r2_needs_12_points_and_low_last_week() -> None:
    few = series([100 - i for i in range(11)])
    assert rule_r2(DAY, few) is None
    steep_but_high = series([140 - 0.5 * i for i in range(42)])  # последняя неделя > 95
    assert rule_r2(DAY, steep_but_high) is None
    sparse_last_week = series([100 - 0.5 * i for i in range(42)])
    for i in range(2, 7):
        sparse_last_week[DAY - timedelta(days=i)] = None
    assert rule_r2(DAY, sparse_last_week) is None


def test_r2_uses_calendar_days_and_inclusive_42_day_window() -> None:
    offsets = (0, 4, 8, 12, 16, 20, 24, 28, 34, 36, 40, 41)
    snaps = {DAY - timedelta(days=41 - i): 100 - i / 2 for i in offsets}
    hit = rule_r2(DAY, snaps)
    assert hit is not None and hit.payload["slope_per_day"] == -0.5
    snaps[DAY - timedelta(days=42)] = snaps.pop(DAY - timedelta(days=41))
    assert rule_r2(DAY, snaps) is None


def test_r2_excludes_slope_of_minus_quarter_and_weekly_mean_of_95() -> None:
    offsets = (1, 7, 10, 20, 23, 24, 25, 29, 30, 35, 37, 39)
    values = (92, 88, 89, 84, 86, 115, 86, 81, 81, 84, 83, 80)
    snaps = {DAY - timedelta(days=41 - i): v for i, v in zip(offsets, values, strict=True)}
    assert rule_r2(DAY, snaps) is None  # точный наклон −0.25, прежде вычислялось −0.25000000000000006
    snaps[DAY - timedelta(days=2)] -= 1
    assert rule_r2(DAY, snaps) is not None

    at_95 = series([114 - i / 2 for i in range(42)])  # среднее посл. недели равно 95
    assert rule_r2(DAY, at_95) is None
    at_95[DAY] = 92.5
    assert rule_r2(DAY, at_95) is not None


def checks(*values: int) -> list[Observation]:
    return [Observation(DAY - timedelta(days=len(values) - 1 - i), v) for i, v in enumerate(values)]


def test_no_repeat_within_14_days() -> None:
    hits = run(declining(), recent_alerts=[("decline", DAY - timedelta(days=13))])
    assert hits == []
    again = run(declining(), recent_alerts=[("decline", DAY - timedelta(days=14))])
    assert [h.kind for h in again] == ["decline"]


def test_r3_absolute_threshold_total_le_6() -> None:
    clock = [Observation(DAY - timedelta(days=30), 10), Observation(DAY, 6)]
    hit = rule_r3(clock, CLOCK_NORM, education_years=10, reads_writes=True)
    assert hit is not None and hit.kind == "clock_drop" and hit.payload["total"] == 6
    assert rule_r3([Observation(DAY, 7)], CLOCK_NORM, education_years=10, reads_writes=True) is None
    first = rule_r3(checks(6), None, education_years=5, reads_writes=None)
    assert first is not None and first.payload == {"total": 6}


def test_r3_drop_from_norm_in_two_consecutive_checks() -> None:
    clock = checks(10, 10, 8, 8)
    assert rule_r3(clock, CLOCK_NORM, education_years=10, reads_writes=True) is not None
    one_drop = checks(10, 10, 8, 9, 8)
    assert rule_r3(one_drop, CLOCK_NORM, education_years=10, reads_writes=True) is None


def test_r3_excludes_both_checks_used_for_baseline() -> None:
    for values, triggers in (((10, 6, 6), False), ((10, 6, 6, 6), True)):
        clock = checks(*values)
        baseline = baseline_for(REGISTRY["clock_total"], clock, as_of=DAY)
        hit = rule_r3(clock, baseline, education_years=None, reads_writes=True)
        assert (hit is not None) == triggers


@pytest.mark.parametrize(("years", "reads"), [(3, True), (10, False), (None, True), (None, None)])
def test_r3_without_absolute_threshold_for_low_or_unknown_education(
    years: int | None, reads: bool | None
) -> None:
    low_norm = Baseline(mean=6.5, sd=1.5, n=2, status="frozen")
    only_absolute = checks(7, 6, 6, 6)
    assert rule_r3(only_absolute, low_norm, education_years=years, reads_writes=reads) is None
    dropped = checks(7, 6, 4, 4)
    assert rule_r3(dropped, low_norm, education_years=years, reads_writes=reads) is not None


def test_r5_orientation_drop() -> None:
    assert rule_r5(checks(5, 5, 3), ORIENT_NORM) is not None
    assert rule_r5(checks(5, 5, 4), ORIENT_NORM) is None
    assert rule_r5([Observation(DAY, 1)], Baseline(5, 0.7, 1, "provisional")) is None
    hit = rule_r5(checks(5, 5, 3), ORIENT_NORM)
    assert hit is not None and hit.kind == "decline" and hit.payload["topic"] == "orientation"
    simultaneous = run(declining(), orientation=checks(5, 5, 3), orientation_baseline=ORIENT_NORM)
    assert simultaneous == [hit]


def test_r5_does_not_compare_check_used_for_baseline() -> None:
    orientation = checks(5, 1)
    baseline = baseline_for(REGISTRY["orientation_score"], orientation, as_of=DAY)
    assert rule_r5(orientation, baseline) is None
    assert rule_r5(checks(5, 1, 1), baseline) is not None


def test_clock_drop_and_decline_independent_spam_buckets() -> None:
    clock = [Observation(DAY, 5)]
    hits = run(declining(), clock=clock, clock_baseline=CLOCK_NORM, recent_alerts=[("decline", DAY)])
    assert [h.kind for h in hits] == ["clock_drop"]
    assert suppress_spam([], DAY, []) == []


def test_alert_texts_keys_and_reversible_causes() -> None:
    assert set(ALERT_TEXTS["ru"]) == set(ALERT_TEXTS["ky"])
    text = alert_text("decline", "ru", name="Апа")
    assert "Апа" in text and "сна" in text and "лекарств" in text
    assert "6/10" in alert_text("clock_drop", "ru", name="Апа", total=6)
    for lang, templates in ALERT_TEXTS.items():
        causes = ("болезн", "лекарств", "стресс") if lang == "ru" else ("уйку", "оору", "дары", "стресс")
        orientation = alert_text("decline", lang, name="Апа", topic="orientation")
        assert orientation == alert_text("decline_orientation", lang, name="Апа")
        for key, value in templates.items():
            assert "Апа" in alert_text(key, lang, name="Апа", total=6)
            assert all(cause in value for cause in causes)
            if lang == "ru":
                assert "сон" in value or "сна" in value
            assert not any(w in value.lower() for w in ("деменц", "альцгеймер", "диагноз"))
