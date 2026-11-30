"""Реестр метрик индекса (ТЗ 8.6.2). Все числа — калибровать на данных (Приложение Б)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

Domain = Literal["memory", "speed", "visuospatial", "language"]
NormKind = Literal["daily", "monthly"]
SdKind = Literal["floor", "fixed", "relative"]
DOMAINS: tuple[Domain, ...] = ("memory", "speed", "visuospatial", "language")


@dataclass(frozen=True)
class Metric:
    key: str
    domain: Domain
    direction: int  # +1 — больше лучше, −1 — меньше лучше
    norm: NormKind
    sd_kind: SdKind
    sd_value: float  # нижняя граница SD, фиксированный SD или доля от нормы


REGISTRY: dict[str, Metric] = {
    m.key: m
    for m in (
        Metric("seq_span", "memory", +1, "daily", "floor", 0.5),
        Metric("pairs_efficiency", "memory", +1, "daily", "floor", 0.05),
        Metric("recall_hits", "memory", +1, "monthly", "fixed", 0.7),
        Metric("seq_rt_log", "speed", -1, "daily", "floor", 0.05),
        Metric("pairs_duration_log", "speed", -1, "daily", "floor", 0.05),
        Metric("trail_duration_log", "speed", -1, "daily", "floor", 0.05),
        Metric("clock_total", "visuospatial", +1, "monthly", "fixed", 1.5),
        Metric("clock_time_log", "speed", -1, "monthly", "fixed", 0.15),
        Metric("speech_info_units", "language", +1, "monthly", "fixed", 1.5),
        Metric("speech_wpm", "language", +1, "monthly", "relative", 0.15),
        Metric("speech_long_pauses_pm", "language", -1, "monthly", "fixed", 1.0),
        Metric("speech_mattr", "language", +1, "monthly", "fixed", 0.05),
        Metric("orientation_score", "memory", +1, "monthly", "fixed", 0.7),
        Metric("fluency_animals", "language", +1, "monthly", "fixed", 3.0),
    )
}

# --- личная норма (ТЗ 8.6.3) ---
DAILY_WARMUP_DAYS = 2  # первые 2 дня — привыкание к игре, в норму не идут
DAILY_WINDOW_DAYS = 21
DAILY_MIN_OBS = 5
DAILY_MAX_WINDOW_DAYS = 60
MONTHLY_BASELINE_TESTS = 2

# --- ежедневный снимок (ТЗ 8.6.4) ---
DAILY_MEDIAN_DAYS = 7  # медиана за [D−6, D]
MONTHLY_CARRY_DAYS = 35  # monthly-метрика переносится вперёд не дольше 35 дней
Z_CLIP = 3.0
MIN_DOMAINS = 2
INDEX_POINTS_PER_SD = 10
INDEX_MIN, INDEX_MAX = 40, 130

# --- метки для семьи (ТЗ 8.6.5) ---
DOMAIN_NORMAL_Z = -0.5
DOMAIN_NOTABLE_Z = -1.5
INDEX_GREEN_MIN = 95
INDEX_YELLOW_MIN = 85
