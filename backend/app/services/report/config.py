"""Константы PDF-отчёта для врача (ТЗ 8.11, Приложение Б)."""

from __future__ import annotations

DEFAULT_DAYS = 90  # `?days=` по умолчанию
MIN_DAYS = 7
MAX_DAYS = 365

SUMMARY_JOURNAL_TOP = 5  # топ событий дневника на первой странице
DATES_SHOWN = 5  # дат в строке «повторяет вопросы — 6: 01.11, 04.11, …»
JOURNAL_ROWS_MAX = 60  # дневник подробно (раздел 8)
EVENT_KINDS = ("sos", "lost", "fall", "geofence_exit", "lost_found", "checkin_missed")  # раздел 2
CLOCK_DRAWINGS_MAX = 8  # рисунков часов в отчёте — последние за период
TRANSCRIPT_FRAGMENT_CHARS = 400  # фрагмент последней расшифровки (раздел 6)
REMINDER_WEEKS_MAX = 26  # соблюдение режима по неделям (раздел 9)

# Рисунок часов в PDF (Pillow): сторона квадрата, поля, толщина линий.
CLOCK_IMAGE_SIDE = 360
CLOCK_IMAGE_PADDING = 14
CLOCK_STROKE_WIDTH = 3
CLOCK_OVERLAY_WIDTH = 2

# Графики (matplotlib): размер в дюймах и разрешение.
CHART_SIZE = (7.2, 2.6)
CHART_DPI = 150
INDEX_BAND = (90, 110)  # полоса обычных колебаний вокруг личной нормы (ТЗ 6.1)
