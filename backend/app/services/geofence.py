"""Геозона (ТЗ 8.9.2): чистая функция шага по одной точке. Время — аргументом `now`.

Состояние `unknown → inside` без тревоги; выход — только после ≥ 2 точек подряд снаружи
с интервалом ≥ 60 с от первой; возврат — только ближе 0.8 радиуса (гистерезис).
Точки хуже 150 м и без точности состояние не меняют. Выход ночью (22:00–06:00 местного) — `critical`.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, time, timedelta
from math import asin, cos, radians, sin, sqrt
from typing import Literal
from zoneinfo import ZoneInfo

# --- Пороги (Приложение Б ТЗ) ---
MAX_ACCURACY_M = 150.0  # точки хуже этого обновляют `last_*`, но не меняют состояние
EXIT_CONFIRM_AFTER = timedelta(seconds=60)  # от первой точки снаружи до подтверждения выхода
EXIT_MIN_POINTS = 2  # столько точек подряд снаружи нужно для выхода
RETURN_FACTOR = 0.8  # возврат — только ближе 0.8 радиуса
NIGHT_START, NIGHT_END = time(22, 0), time(6, 0)  # ночной выход — `critical`
EARTH_RADIUS_M = 6_371_000.0

State = Literal["unknown", "inside", "outside"]
Event = Literal["exit", "return"]
Severity = Literal["info", "warning", "critical"]


@dataclass(frozen=True)
class Zone:
    enabled: bool
    home_lat: float | None
    home_lng: float | None
    radius_m: int


@dataclass(frozen=True)
class Track:
    """Состояние геозоны подопечного (поля `care_recipients`)."""

    state: State
    candidate_since: datetime | None = None
    candidate_count: int = 0


@dataclass(frozen=True)
class Point:
    lat: float
    lng: float
    accuracy_m: float | None


@dataclass(frozen=True)
class Step:
    track: Track
    changed: bool  # состояние inside/outside/unknown изменилось
    event: Event | None = None
    severity: Severity | None = None
    distance_m: float | None = None
    night: bool = False


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    p1, p2 = radians(lat1), radians(lat2)
    dp, dl = p2 - p1, radians(lng2 - lng1)
    h = sin(dp / 2) ** 2 + cos(p1) * cos(p2) * sin(dl / 2) ** 2
    return 2 * EARTH_RADIUS_M * asin(min(1.0, sqrt(h)))


def is_night(now: datetime, tz: ZoneInfo) -> bool:
    local = now.astimezone(tz).time()
    return local >= NIGHT_START or local < NIGHT_END


def step(track: Track, zone: Zone, point: Point, now: datetime, tz: ZoneInfo) -> Step:
    """Один шаг геозоны по точке `point`, полученной в момент `now`."""
    home_lat, home_lng = zone.home_lat, zone.home_lng
    if not zone.enabled or home_lat is None or home_lng is None:
        return Step(track, changed=False)
    if point.accuracy_m is None or point.accuracy_m > MAX_ACCURACY_M:  # TODO(QUESTION-16): без точности
        return Step(track, changed=False)
    dist = haversine_m(point.lat, point.lng, home_lat, home_lng)

    if dist > zone.radius_m:
        if track.state == "outside":
            return Step(Track("outside"), changed=False, distance_m=dist)
        since = track.candidate_since or now
        count = track.candidate_count + 1 if track.candidate_since else 1
        if count >= EXIT_MIN_POINTS and now - since >= EXIT_CONFIRM_AFTER:
            night = is_night(now, tz)
            return Step(
                Track("outside"),
                changed=True,
                event="exit",
                severity="critical" if night else "warning",
                distance_m=dist,
                night=night,
            )
        return Step(Track(track.state, since, count), changed=False, distance_m=dist)

    # Внутри радиуса: кандидат на выход сбрасывается.
    if track.state == "unknown":
        return Step(Track("inside"), changed=True, distance_m=dist)
    if track.state == "outside":
        if dist < RETURN_FACTOR * zone.radius_m:
            return Step(Track("inside"), changed=True, event="return", severity="info", distance_m=dist)
        return Step(Track("outside"), changed=False, distance_m=dist)
    return Step(Track("inside"), changed=False, distance_m=dist)
