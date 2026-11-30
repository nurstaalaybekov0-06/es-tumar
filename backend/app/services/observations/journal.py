"""Дневник наблюдений: группы типов записей (ТЗ 8.15.3) — для фильтров, сигналов (8.24) и отчёта."""

from __future__ import annotations

JOURNAL_GROUPS: dict[str, str | None] = {
    "repeats_questions": "memory",
    "not_recognized": "memory",
    "got_lost": "safety",
    "left_stove_gas": "safety",
    "medication_error": "daily",
    "lost_things": "memory",
    "day_night": "daily",
    "mood_change": "mood",
    "unusual_behavior": "discuss_urgently",
    "fall": "safety",
    "sudden_confusion": "acute",
    "other": None,
}
