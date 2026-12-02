"""Допустимые значения текстовых полей (совпадают с CHECK-ограничениями ТЗ 9)."""

from __future__ import annotations

LOCALES = ("ru", "ky")
GENDERS = ("f", "m")
GEOFENCE_STATES = ("unknown", "inside", "outside")
FALL_SENSORS = ("available", "unavailable", "no_permission")  # датчик падений на телефоне (8.9.3)
SUPPORT_LEVELS = ("independent", "supported", "supervised")
SIGNAL_LEVELS = ("watch", "discuss", "visit", "urgent")
CIRCLE_ROLES = ("owner", "member")
REMINDER_KINDS = ("medication", "meal", "water", "gas", "custom")
REMINDER_EVENT_STATUSES = ("pending", "notified", "confirmed", "missed", "skipped")
CONFIRMED_BY = ("elder", "family")
SESSION_KINDS = ("screening", "daily")
EXCLUDED_REASONS = ("unwell", "acute", "manual")
CLOCK_LEVELS = ("ok", "attention", "concern")
SPEECH_TASKS = ("picture", "animals")
SPEECH_STATUSES = ("ok", "too_short", "unavailable", "error", "pending_count")
SPEECH_SCORING_METHODS = ("llm", "keywords", "lexicon", "family")
GAMES = ("sequence", "pairs", "trail", "recall", "orientation")
BASELINE_STATUSES = ("provisional", "frozen")
ALERT_KINDS = (
    "sos",
    "lost",
    "fall",
    "geofence_exit",
    "geofence_return",
    "missed_reminder",
    "decline",
    "clock_drop",
    "checkin_missed",
    "lost_found",
    "acute_change",
    "observation_flag",
    "mood_flag",
)
ALERT_SEVERITIES = ("info", "warning", "critical")
DOCTOR_SHARE_PERIODS = (30, 90, 180)
QUESTIONNAIRE_KINDS = ("iqcode16", "iadl8", "gds15")
RESPONDENTS = ("family", "elder")
JOURNAL_KINDS = (
    "repeats_questions",
    "not_recognized",
    "got_lost",
    "left_stove_gas",
    "medication_error",
    "lost_things",
    "day_night",
    "mood_change",
    "unusual_behavior",
    "fall",
    "sudden_confusion",
    "other",
)
ID_CARD_SCAN_KINDS = ("view", "notify")
MESSAGE_KINDS = ("day_note", "postcard")
