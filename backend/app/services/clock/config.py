"""Пороги оценки теста часов (ТЗ 8.1.4–8.1.8, Приложение Б).

Все расстояния — доли радиуса R подогнанного круга (или высоты цифры h при склейке чисел), поэтому
оценка не зависит от масштаба рисунка. Числа — продуктовая эвристика: команда калибрует их на данных.
"""

from __future__ import annotations

MODEL_VERSION_RULES = "clock-rules-1.0"

# --- Вход и вычислительные лимиты ----------------------------------------------------------------
MAX_STROKES = 400
MAX_POINTS = 20_000
MAX_EVENTS = MAX_STROKES * 2
MAX_CANVAS_SIDE = 4096
MAX_DEVICE_PIXEL_RATIO = 10
# Pointer capture позволяет выйти за холст. Ограничение оставляет запас за его границами.
MAX_COORDINATE_MAGNITUDE = 16 * MAX_CANVAS_SIDE
MAX_TIME_MS = 2**53 - 1  # наибольшее безопасное целое JavaScript
MAX_RESAMPLED_POINTS = 1024  # на штрих, в том числе при аномально малом R

# --- Шаг A. Контур --------------------------------------------------------------------------------
CONTOUR_SECTORS = 36  # 10-градусные секторы для coverage
CONTOUR_SCORE2_COVERAGE = 0.94
CONTOUR_SCORE2_ROUNDNESS = 0.08
CONTOUR_SCORE2_ASPECT = 0.85
CONTOUR_SCORE1_COVERAGE = 0.60
CONTOUR_SCORE1_ROUNDNESS = 0.20
CONTOUR_TOO_SMALL_RATIO = 0.15  # R < 0.15 * min(w, h) холста — только информативно

# Нет контура: центр и радиус оцениваются в два прохода (ТЗ 8.1.4, шаг A, п. 4).
FALLBACK_R_RATIO = 0.4  # R = 0.4 * min(w, h) холста
NUMBERS_RING_R = 0.82  # числа ожидаются на 0.82R
RECENTER_MIN_NUMBERS = 4

# --- Шаг B. Цифры ---------------------------------------------------------------------------------
DOT_MAX_LEN_R = 0.02  # штрихи короче — точки, игнорируются
# Два штриха — одна цифра, если их bbox пересекаются после расширения на GLYPH_PAD_R.
# Интерпретация ТЗ: расширение bbox на 0.02R в сумме (по 0.01R с каждой стороны), иначе синтетический
# зазор ≈0.03R между цифрами 10/11/12 (ТЗ 8.1.11) склеивал бы их в один глиф (QUESTION-3).
GLYPH_PAD_R = 0.02
GLYPH_MAX_SIZE_R = 0.6  # глиф крупнее — не цифра (`unrecognized`)
SPLIT_MIN_ASPECT = 1.3  # w/h > 1.3 — пробуем разрезать слитное двузначное число
SPLIT_MIN_CONF = 0.6
SPLIT_RESAMPLE_R = 0.005  # шаг семплирования для вертикальной проекции
SPLIT_PROJECTION_BINS = 24
SPLIT_EDGE_FRACTION = 0.1  # не искать минимум у самого края глифа
CONTEXT_MAX_CONF = 0.6  # ниже — контекстное декодирование по положению
CONTEXT_MIN_PROB = 0.2
UNREADABLE_CONF = 0.5
LABEL_HINT_CONFIDENCE = 0.99
MERGE_MAX_GAP_H = 0.6  # склейка «1» + следующая цифра: зазор < 0.6h
MERGE_MAX_DY_H = 0.5  # вертикальные центры отличаются меньше чем на 0.5h
MERGE_FALLBACK_GAP_H = 0.3  # не подряд по времени — только если зазор < 0.3h
MISPLACED_MINOR_DEG = 20.0
MISPLACED_GROSS_DEG = 45.0
OUTSIDE_R = 1.2
CENTER_CROWDED_R = 0.35
CCW_MIN_PAIRS = 4
CCW_MIN_SHARE = 0.5  # флаг, если больше 50% пар идут против часовой
CROWDED_MIN_NUMBERS = 8
CROWDED_GAP_DEG = 100.0
GROSS_MISPLACED_COUNT = 3
GROSS_OUTSIDE_COUNT = 3
NUMBERS_MIN_VALID = 4  # меньше — балл цифр 0
NUMBERS_SCORE4_MAX_MINOR = 1

# --- Шаг C. Стрелки -------------------------------------------------------------------------------
HAND_MIN_LEN_R = 0.05
HAND_RESAMPLE_STEP_R = 0.02
HAND_KINK_DEG = 60.0  # излом сильнее — разрезаем штрих
HAND_KINK_WINDOW_STEPS = 2  # окно измерения поворота по каждую сторону вершины
HAND_CENTER_SPLIT_NEAR_R = 0.3  # штрих проходит ближе к центру…
HAND_CENTER_SPLIT_ENDS_R = 0.4  # …а оба конца дальше — режем в ближайшей к центру точке («галочка»)
RADIAL_NEAR_CENTER_R = 0.3
RADIAL_MIN_LEN_R = 0.25
RADIAL_MIN_STRAIGHTNESS = 0.8
HAND_MERGE_DEG = 12.0  # стрелку обвели дважды
HOUR_TARGET_DEG = 335.0  # 11 ч 10 мин = (11 + 10/60) * 30
MINUTE_TARGET_DEG = 60.0  # на «2»
HAND_OK_DEG = 15.0
HAND_MINOR_DEG = 25.0
MINUTE_AT_10_DEG = 300.0
MINUTE_AT_10_TOL_DEG = 15.0
HAND_SIZE_RATIO = 1.15  # L_min / L_hour ≥ 1.15
HAND_LENGTH_PENALTY = 25.0  # штраф назначения, если минутная короче часовой
HANDS_DIGITAL_MIN_DIGITS = 3
HANDS_MANY_MIN_COUNT = 4

# --- Метрики процесса (только информативно) -------------------------------------------------------
LONG_PAUSE_S = 3.0
PROCESS_LONG_HANDS_LATENCY_S = 15.0
PROCESS_SLOW_TOTAL_S = 180.0
PROCESS_MANY_CORRECTIONS = 4
PROCESS_MANY_PAUSES = 5
ANCHOR_NUMBERS = frozenset({12, 3, 6, 9})
ANCHOR_FIRST_N = 4

# --- Уровень (ТЗ 8.1.8; проверить с неврологом — QUESTION-1) --------------------------------------
LEVEL_OK_MIN = 9
LEVEL_ATTENTION_MIN = 7
EDUCATION_MIN_YEARS = 5  # меньше — уровень не показывается
