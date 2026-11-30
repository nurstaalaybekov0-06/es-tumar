"""Задача 3.1: правила сессий (ТЗ 8.5, 8.16, 8.22, 8.24.4) и местный день."""

from __future__ import annotations

from datetime import UTC, date, datetime

import pytest

from app.services.sessions import decide_session, local_day

TODAY = date(2026, 11, 30)


def decide(**kw):
    base = {"kind": "daily", "support_level": "independent", "assisted": False, "feeling": "good",
            "acute_window_until": None, "today": TODAY}  # fmt: skip
    base.update(kw)
    return decide_session(**base)


def test_independent_ok() -> None:
    d = decide()
    assert d.allowed and not d.excluded and d.reason is None


@pytest.mark.parametrize("kind", ["daily", "screening"])
def test_supervised_disables_sessions(kind: str) -> None:
    d = decide(kind=kind, support_level="supervised", assisted=True)
    assert not d.allowed and d.code == "SESSIONS_DISABLED"


def test_supported_screening_requires_relative_but_practice_does_not() -> None:
    assert decide(kind="screening", support_level="supported").code == "ASSISTANCE_REQUIRED"
    assert decide(kind="screening", support_level="supported", assisted=True).allowed
    assert decide(kind="daily", support_level="supported").allowed


def test_bad_feeling_excluded_unwell_so_so_counts() -> None:
    d = decide(feeling="bad")
    assert d.allowed and d.excluded and d.reason == "unwell"
    assert not decide(feeling="so_so").excluded


def test_acute_window_excludes_until_end_inclusive() -> None:
    assert decide(acute_window_until=TODAY).reason == "acute"
    assert decide(acute_window_until=date(2026, 12, 5), feeling="bad").reason == "acute"
    assert not decide(acute_window_until=date(2026, 11, 29)).excluded


def test_local_day_in_bishkek() -> None:
    # 20:30 UTC 30.11 — уже 01:30 1.12 в Бишкеке (UTC+6)
    assert local_day(datetime(2026, 11, 30, 20, 30, tzinfo=UTC), "Asia/Bishkek") == date(2026, 12, 1)
    assert local_day(datetime(2026, 11, 30, 17, 59, tzinfo=UTC), "Asia/Bishkek") == date(2026, 11, 30)


@pytest.mark.parametrize(
    ("instant", "day"),
    [
        ("2026-03-08T04:59:59Z", date(2026, 3, 7)),
        ("2026-03-08T05:00:00Z", date(2026, 3, 8)),
        ("2026-03-09T03:59:59Z", date(2026, 3, 8)),
        ("2026-03-09T04:00:00Z", date(2026, 3, 9)),
        ("2026-11-01T01:30:00-04:00", date(2026, 11, 1)),
        ("2026-11-01T01:30:00-05:00", date(2026, 11, 1)),
    ],
)
def test_local_day_across_dst(instant: str, day: date) -> None:
    assert local_day(datetime.fromisoformat(instant), "America/New_York") == day
