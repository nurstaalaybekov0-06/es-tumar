"""Пороги наблюдений семьи (ТЗ 8.15, 21). Калибровать после пилота — без изменения кода правил."""

from __future__ import annotations

from datetime import timedelta

# --- Short IQCODE (A. F. Jorm, 16 пунктов), ТЗ 8.15.1 -------------------------------------------------
IQCODE_ITEMS: tuple[str, ...] = tuple(str(i) for i in range(1, 17))
IQCODE_DONT_KNOW = "dk"  # «Не знаю» — не учитывается
IQCODE_MIN_ANSWERED = 13  # меньше — «Слишком много ответов „не знаю“», valid = false
IQCODE_THRESHOLD = 3.31  # score ≥ 3.31 → «заметные изменения» (в исследованиях 3.3–3.6)
IQCODE_RISE = 0.25  # рост между двумя опросниками одного родственника
IQCODE_WORSE_MIN = 4  # ответы 4–5 попадают в «Что стало хуже»
QUESTIONNAIRE_INTERVAL_DAYS = 90  # частота IQCODE и повседневных дел (напоминание, 8.7.3)

# --- GDS-15 (настроение, 8.23; подсчёт — задача 7.4) ------------------------------------------------------
GDS_THRESHOLD = 5  # сумма > 5 → источник «Настроение» (8.24.1)

# --- Повседневные дела (8 областей Lawton IADL), ТЗ 8.15.2 --------------------------------------------
IADL_AREAS: tuple[str, ...] = (
    "phone",
    "shopping",
    "cooking",
    "housekeeping",
    "laundry",
    "transport",
    "medication",
    "money",
)
# Сам(а) / с небольшой помощью или напоминанием / только с помощью / не делает / не делал(а) и раньше.
IADL_ANSWERS: tuple[str, ...] = ("self", "light_help", "full_help", "not_doing", "never")
IADL_SELF = "self"
IADL_NEVER = "never"  # область не учитывается: это не потеря
IADL_STRONG_LOSS_AREAS: tuple[str, ...] = ("medication", "money")  # сильный сигнал (8.24.2)

# --- Дневник наблюдений, ТЗ 8.15.3 ----------------------------------------------------------------------
JOURNAL_COUNT_DAYS = 30  # счётчики в ленте
JOURNAL_MAX_AGE = timedelta(days=365)  # запись о событии старше года — скорее всего, опечатка в дате
JOURNAL_FUTURE_SKEW = timedelta(minutes=5)  # допуск на расхождение часов телефона
JOURNAL_PAGE_DEFAULT = 20
JOURNAL_PAGE_MAX = 100
