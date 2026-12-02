"""Геозона (ТЗ 15.2): выход после 2 точек ≥ 60 с, точность > 150 м не в счёт, возврат < 0.8R, одна тревога."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from math import pi
from zoneinfo import ZoneInfo

import pytest

from app.services.geofence import (
    EARTH_RADIUS_M,
    EXIT_CONFIRM_AFTER,
    Point,
    Track,
    Zone,
    haversine_m,
    step,
)

TZ = ZoneInfo("Asia/Bishkek")  # UTC+6
HOME = (42.8746, 74.5698)
ZONE = Zone(enabled=True, home_lat=HOME[0], home_lng=HOME[1], radius_m=500)
DAY = datetime(2026, 12, 2, 8, 0, tzinfo=UTC)  # 14:00 местного
NIGHT = datetime(2026, 12, 2, 18, 0, tzinfo=UTC)  # 00:00 местного
M_PER_DEG = EARTH_RADIUS_M * pi / 180


def at(dist_m: float, accuracy: float | None = 20) -> Point:
    return Point(HOME[0] + dist_m / M_PER_DEG, HOME[1], accuracy)


INSIDE = Track("inside")


def run(points: list[tuple[timedelta, Point]], start: Track = INSIDE, t0: datetime = DAY):
    track, steps = start, []
    for offset, point in points:
        s = step(track, ZONE, point, t0 + offset, TZ)
        track = s.track
        steps.append(s)
    return track, steps


def test_haversine() -> None:
    assert haversine_m(*HOME, *HOME) == 0
    assert haversine_m(HOME[0], HOME[1], HOME[0] + 1000 / M_PER_DEG, HOME[1]) == pytest.approx(1000, abs=0.5)


def test_exit_needs_two_points_60_seconds_apart() -> None:
    track, steps = run([(timedelta(0), at(800)), (timedelta(seconds=59), at(800))])
    assert track.state == "inside" and track.candidate_count == 2
    assert all(s.event is None for s in steps)
    s = step(track, ZONE, at(800), DAY + EXIT_CONFIRM_AFTER, TZ)
    assert (s.track.state, s.event, s.severity, s.changed) == ("outside", "exit", "warning", True)
    assert s.distance_m == pytest.approx(800, abs=1) and s.track.candidate_since is None


def test_single_point_never_exits_even_after_long_gap() -> None:
    track, steps = run([(timedelta(0), at(800))])
    assert track.state == "inside" and track.candidate_since == DAY and steps[0].event is None
    # Вторая точка через 10 минут — выход (две точки, интервал ≥ 60 с).
    s = step(track, ZONE, at(800), DAY + timedelta(minutes=10), TZ)
    assert s.event == "exit"


def test_point_inside_resets_candidate() -> None:
    track, _ = run(
        [(timedelta(0), at(800)), (timedelta(seconds=30), at(100)), (timedelta(seconds=70), at(800))]
    )
    assert track.state == "inside" and track.candidate_since == DAY + timedelta(seconds=70)
    assert track.candidate_count == 1


@pytest.mark.parametrize("accuracy", [151, 500, None])
def test_inaccurate_points_are_ignored(accuracy: float | None) -> None:
    track, steps = run(
        [(timedelta(0), at(800, accuracy)), (timedelta(minutes=5), at(800, accuracy))], start=Track("inside")
    )
    assert track == Track("inside") and all(not s.changed and s.event is None for s in steps)
    # И не сбрасывают кандидата.
    track, _ = run(
        [(timedelta(0), at(800)), (timedelta(seconds=30), at(0, 300)), (timedelta(seconds=60), at(800))]
    )
    assert track.state == "outside"


def test_accuracy_150_counts() -> None:
    track, _ = run([(timedelta(0), at(800, 150)), (timedelta(seconds=60), at(800, 150))])
    assert track.state == "outside"


def test_one_alert_per_exit_and_return_only_below_08r() -> None:
    track, steps = run(
        [
            (timedelta(0), at(800)),
            (timedelta(seconds=60), at(800)),
            (timedelta(seconds=120), at(900)),
            (timedelta(seconds=180), at(2000)),
            (timedelta(seconds=240), at(450)),  # внутри R, но не ближе 0.8R
            (timedelta(seconds=300), at(401)),
            (timedelta(seconds=360), at(600)),  # снова снаружи — состояние outside, без новой тревоги
            (timedelta(seconds=420), at(399)),
        ]
    )
    assert [s.event for s in steps] == [None, "exit", None, None, None, None, None, "return"]
    assert steps[-1].severity == "info" and track == Track("inside")


def test_return_then_new_exit_gives_new_alert() -> None:
    _, steps = run(
        [
            (timedelta(0), at(800)),
            (timedelta(seconds=60), at(800)),
            (timedelta(seconds=120), at(100)),
            (timedelta(seconds=180), at(800)),
            (timedelta(seconds=240), at(800)),
        ]
    )
    assert [s.event for s in steps] == [None, "exit", "return", None, "exit"]


def test_unknown_becomes_inside_without_alert_and_can_exit() -> None:
    s = step(Track("unknown"), ZONE, at(100), DAY, TZ)
    assert s.track == Track("inside") and s.changed and s.event is None
    # Из unknown выход тоже подтверждается двумя точками.
    track, steps = run([(timedelta(0), at(800)), (timedelta(seconds=60), at(800))], start=Track("unknown"))
    assert track.state == "outside" and steps[-1].event == "exit"
    # Неизвестное состояние снаружи не меняется на «внутри» до подтверждения.
    assert steps[0].track.state == "unknown"


def test_night_exit_is_critical() -> None:
    _, steps = run([(timedelta(0), at(800)), (timedelta(seconds=60), at(800))], t0=NIGHT)
    assert steps[-1].severity == "critical" and steps[-1].night is True
    # 06:00 местного — уже день.
    morning = datetime(2026, 12, 2, 0, 0, tzinfo=UTC) - timedelta(seconds=60)
    _, steps = run([(timedelta(0), at(800)), (timedelta(seconds=60), at(800))], t0=morning)
    assert steps[-1].severity == "warning"


@pytest.mark.parametrize(
    "zone",
    [
        Zone(enabled=False, home_lat=HOME[0], home_lng=HOME[1], radius_m=500),
        Zone(enabled=True, home_lat=None, home_lng=None, radius_m=500),
    ],
)
def test_disabled_zone_or_no_home_changes_nothing(zone: Zone) -> None:
    track = Track("inside")
    for offset in (0, 60, 120):
        s = step(track, zone, at(5000), DAY + timedelta(seconds=offset), TZ)
        assert s == step(track, zone, at(5000), DAY, TZ)
        assert not s.changed and s.event is None and s.track == track
