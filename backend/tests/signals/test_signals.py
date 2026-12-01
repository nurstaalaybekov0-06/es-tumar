"""Уровень рекомендации по четырём источникам (ТЗ 8.24.1–8.24.2, 15.2 «Сигналы»)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from app.services.signals import AlertFact, Facts, JournalFact, QuestionnaireFact, evaluate

NOW = datetime(2026, 11, 30, 12, 0, tzinfo=UTC)  # 18:00 в Бишкеке
TZ = "Asia/Bishkek"


def days(n: float) -> datetime:
    return NOW - timedelta(days=n)


def run(facts: Facts, support_level: str = "independent", education_years: int | None = 10):
    return evaluate(facts, support_level=support_level, education_years=education_years, timezone=TZ, now=NOW)


def alert(kind: str, ago: float, severity: str = "warning", resolved: bool = False) -> AlertFact:
    return AlertFact(kind, severity, days(ago), resolved)


def iq(ago: float, score: float, *flags: str, valid: bool = True) -> QuestionnaireFact:
    return QuestionnaireFact("iqcode16", days(ago), valid, score, flags)


def iadl(ago: float, *flags: str) -> QuestionnaireFact:
    return QuestionnaireFact("iadl8", days(ago), True, 6, flags)


def journal(kind: str, *ago: float) -> tuple[JournalFact, ...]:
    return tuple(JournalFact(kind, days(a)) for a in ago)


def test_no_sources_is_watch() -> None:
    result = run(Facts())
    assert result.level == "watch"
    assert {k: s.status for k, s in result.sources.items()} == dict.fromkeys(
        ("tests", "observations", "daily_life", "mood"), "ok"
    )


def test_one_ordinary_source_is_discuss() -> None:
    result = run(Facts(alerts=(alert("decline", 10),)))
    assert result.level == "discuss"
    assert result.sources["tests"].status == "warn"
    assert [r.code for r in result.sources["tests"].reasons] == ["decline"]
    assert result.sources["tests"].reasons[0].day == "2026-11-20"


def test_two_sources_is_visit() -> None:
    facts = Facts(alerts=(alert("decline", 5),), journal=journal("mood_change", 1, 2, 3))
    assert run(facts).level == "visit"


@pytest.mark.parametrize(
    "facts",
    [
        Facts(questionnaires=(iq(3, 3.44, "iqcode_threshold"),)),
        Facts(questionnaires=(iadl(3, "iadl_loss:money"),)),
        Facts(questionnaires=(iadl(3, "iadl_loss:medication"),)),
        Facts(alerts=(alert("lost_found", 1, "critical"),)),
        Facts(alerts=(alert("lost", 1, "critical"),)),
        Facts(journal=journal("unusual_behavior", 2)),
        Facts(alerts=(alert("clock_drop", 4),)),  # образование ≥ 5 лет
    ],
)
def test_strong_signal_with_one_source_is_visit(facts: Facts) -> None:
    result = run(facts)
    assert result.level == "visit" and result.strong


def test_ordinary_observations_are_discuss() -> None:
    assert run(Facts(questionnaires=(iq(3, 3.2, "iqcode_rise"),))).level == "discuss"
    assert run(Facts(questionnaires=(iadl(3, "iadl_loss:cooking"),))).level == "discuss"
    assert run(Facts(journal=journal("got_lost", 10))).level == "discuss"


def test_clock_drop_not_strong_with_low_or_unknown_education() -> None:
    facts = Facts(alerts=(alert("clock_drop", 4),))
    assert run(facts, education_years=4).level == "discuss"
    assert run(facts, education_years=None).level == "discuss"
    assert run(facts, education_years=5).level == "visit"


def test_supervised_has_no_tests_source() -> None:
    result = run(Facts(alerts=(alert("decline", 2), alert("clock_drop", 2))), support_level="supervised")
    assert result.sources["tests"].status == "na" and result.sources["tests"].reasons == []
    assert result.level == "watch"


def test_windows_60_30_14_days() -> None:
    assert run(Facts(alerts=(alert("decline", 61),))).level == "watch"
    assert run(Facts(alerts=(alert("decline", 59),))).level == "discuss"
    assert run(Facts(journal=journal("repeats_questions", 1, 10, 31))).level == "watch"  # 2 за 30 дней
    memory = run(Facts(journal=journal("repeats_questions", 1, 10) + journal("lost_things", 29)))
    assert memory.level == "discuss" and memory.sources["observations"].reasons[0].params == {"count": 3}
    assert run(Facts(alerts=tuple(alert("checkin_missed", a) for a in (1, 5, 15)))).level == "watch"
    assert run(Facts(alerts=tuple(alert("checkin_missed", a) for a in (1, 5, 13)))).level == "discuss"


def test_daily_life_reasons() -> None:
    assert run(Facts(medication=(79, 100))).sources["daily_life"].reasons[0].params == {"percent": 79}
    assert run(Facts(medication=(80, 100))).level == "watch"
    # 79,8 % — ниже порога 80 %; показывается целым вниз, чтобы не выглядеть как 80 %.
    assert run(Facts(medication=(79, 99))).sources["daily_life"].reasons[0].params == {"percent": 79}
    assert run(Facts(medication=(0, 0))).level == "watch"  # нет напоминаний — нет данных
    # 23:30 и 12:00 по Бишкеку (UTC+6)
    night = AlertFact("geofence_exit", "warning", datetime(2026, 11, 29, 17, 30, tzinfo=UTC))
    day = AlertFact("geofence_exit", "warning", datetime(2026, 11, 29, 6, 0, tzinfo=UTC))
    assert run(Facts(alerts=(night,))).sources["daily_life"].reasons[0].code == "geofence_night"
    assert run(Facts(alerts=(day,))).level == "watch"
    phone = (alert("fall", 3, "critical"), alert("fall", 4, "info"))  # «я в порядке» не считается
    falls = Facts(alerts=phone, journal=journal("fall", 20))
    assert run(falls).sources["daily_life"].reasons[0].params == {"count": 2}
    assert run(Facts(journal=journal("fall", 20))).level == "watch"


@pytest.mark.parametrize(
    ("hour", "minute", "warn"), [(21, 59, False), (22, 0, True), (5, 59, True), (6, 0, False)]
)
def test_night_boundary_in_recipient_timezone(hour: int, minute: int, warn: bool) -> None:
    at = datetime(2026, 11, 29, hour, minute, tzinfo=ZoneInfo(TZ)).astimezone(UTC)
    facts = Facts(alerts=(AlertFact("geofence_exit", "warning", at),))
    assert (run(facts).sources["daily_life"].status == "warn") is warn


def test_mood_source() -> None:
    gds = QuestionnaireFact("gds15", days(5), True, 6, ())
    assert run(Facts(questionnaires=(gds,))).sources["mood"].status == "warn"
    calm = QuestionnaireFact("gds15", days(5), True, 5, ())
    assert run(Facts(questionnaires=(calm,))).level == "watch"
    assert run(Facts(journal=journal("mood_change", 1, 2))).level == "watch"


def test_invalid_iqcode_and_old_flags_ignored() -> None:
    assert run(Facts(questionnaires=(iq(3, 4.0, "iqcode_threshold", valid=False),))).level == "watch"
    assert run(Facts(questionnaires=(iq(61, 4.0, "iqcode_threshold"),))).level == "watch"
    assert run(Facts(questionnaires=(iq(60, 3.31),))).level == "visit"
    assert run(Facts(questionnaires=(iq(60, 3.30),))).level == "watch"


def test_acute_change_in_72_hours_is_urgent_until_resolved() -> None:
    assert run(Facts(alerts=(alert("acute_change", 2.9, "critical"),))).level == "urgent"
    assert run(Facts(alerts=(alert("acute_change", 3.1, "critical"),))).level == "watch"
    resolved = Facts(alerts=(alert("acute_change", 1, "critical", resolved=True),))
    assert run(resolved).level == "watch"


def test_urgency_uses_r4_occurrence_not_alert_creation() -> None:
    stale = AlertFact("acute_change", "warning", NOW, occurred_at=days(4))
    boundary = AlertFact("acute_change", "critical", NOW, occurred_at=days(3))
    assert run(Facts(alerts=(stale,))).level == "watch"
    result = run(Facts(alerts=(boundary, stale)))
    assert result.level == "urgent" and result.acute_since == days(3)
