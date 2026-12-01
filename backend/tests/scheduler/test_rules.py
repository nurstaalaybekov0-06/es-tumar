"""Чистые правила тика (ТЗ 8.7.3, 8.19)."""

from __future__ import annotations

from datetime import date, datetime, time
from zoneinfo import ZoneInfo

import pytest

from app.services.scheduler import checkin_due, daily_job_due, iqcode_reminder_due

TZ = ZoneInfo("Asia/Bishkek")
DEADLINE = time(11, 0)


def at(hhmm: str, day: int = 1) -> datetime:
    return datetime.combine(date(2026, 12, day), time.fromisoformat(hhmm), tzinfo=TZ)


def test_checkin_alert_only_after_deadline_without_checkin_and_activity() -> None:
    assert not checkin_due(at("10:59"), DEADLINE, None, None, None)
    assert checkin_due(at("11:00"), DEADLINE, None, None, None)
    assert not checkin_due(at("11:00"), DEADLINE, None, None, date(2026, 12, 1))  # одна тревога в день


@pytest.mark.parametrize(
    ("checkin", "seen", "expected"),
    [
        (at("07:30"), None, False),  # отметка сегодня
        (None, at("05:00"), False),  # активность в приложении после 05:00
        (None, at("04:59"), True),  # активность ночью до 05:00 не считается
    ],
)
def test_checkin_today_and_activity(checkin: datetime | None, seen: datetime | None, expected: bool) -> None:
    assert checkin_due(at("12:00"), DEADLINE, checkin, seen, None) is expected


def test_yesterday_checkin_does_not_count() -> None:
    yesterday = datetime(2026, 11, 30, 9, 0, tzinfo=TZ)
    assert checkin_due(at("11:30"), DEADLINE, yesterday, yesterday, date(2026, 11, 30))


def test_deadline_before_morning_waits_for_five() -> None:
    assert not checkin_due(at("04:30"), time(4, 0), None, None, None)
    assert checkin_due(at("05:00"), time(4, 0), None, None, None)


def test_daily_job_at_20_once_a_day() -> None:
    assert not daily_job_due(at("19:59"), None)
    assert daily_job_due(at("20:00"), date(2026, 11, 30))
    assert not daily_job_due(at("23:00"), date(2026, 12, 1))


def test_iqcode_reminder_every_90_days_not_more_than_weekly() -> None:
    today = date(2026, 12, 1)
    assert not iqcode_reminder_due(today, date(2026, 9, 3), None)  # 89 дней
    assert iqcode_reminder_due(today, date(2026, 9, 2), None)  # 90 дней
    assert not iqcode_reminder_due(today, date(2026, 1, 1), date(2026, 11, 25))  # 6 дней назад уже напоминали
    assert iqcode_reminder_due(today, date(2026, 1, 1), date(2026, 11, 24))
