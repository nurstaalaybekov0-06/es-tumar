"""Границы местного дня и отметки телефона, общий payload пропуска (ТЗ 8.7.3, 10.6)."""

import uuid
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from app.models import ReminderEvent
from app.services.reminders import confirmation_time, local_day_bounds, mark_missed


@pytest.mark.parametrize(("month", "day", "hours"), [(3, 8, 23), (11, 1, 25)])
def test_local_day_bounds_cover_dst(month: int, day: int, hours: int) -> None:
    start, end = local_day_bounds(datetime(2026, month, day, 14, tzinfo=UTC), ZoneInfo("America/New_York"))
    assert start.day == day and start.hour == end.hour == 0
    assert end.astimezone(UTC) - start.astimezone(UTC) == timedelta(hours=hours)


def test_confirmation_accepts_only_plausible_press_time() -> None:
    now = datetime(2026, 12, 2, 11, tzinfo=UTC)
    scheduled = now - timedelta(minutes=20)
    earliest_press = scheduled - timedelta(hours=1)
    assert confirmation_time(scheduled, now, earliest_press) == earliest_press
    for rejected in (earliest_press - timedelta(microseconds=1), now + timedelta(seconds=1), None):
        assert confirmation_time(scheduled, now, rejected) == now
    oldest = now - timedelta(days=2)
    assert confirmation_time(oldest, now, oldest) == oldest
    assert confirmation_time(oldest, now, oldest - timedelta(seconds=1)) == now


def test_missed_changes_status_and_uses_local_telegram_time() -> None:
    scheduled = datetime(2026, 12, 2, 3, tzinfo=UTC)
    now = scheduled + timedelta(minutes=30)
    recipient = uuid.uuid4()
    event = ReminderEvent(
        id=uuid.uuid4(), recipient_id=recipient, reminder_id=uuid.uuid4(), scheduled_for=scheduled
    )
    alert, message = mark_missed(event, "Утренние таблетки", "Asia/Bishkek", now)
    assert event.status == "missed" and event.escalated_at == now
    assert alert.payload == {
        "reminder_event_id": str(event.id),
        "reminder_id": str(event.reminder_id),
        "title": "Утренние таблетки",
        "time": "09:00",
    }
    assert (alert.kind, alert.severity, message.recipient_id, message.alert_id) == (
        "missed_reminder",
        "warning",
        recipient,
        alert.id,
    )
    assert message.params == {"title": "Утренние таблетки", "time": "09:00"}
