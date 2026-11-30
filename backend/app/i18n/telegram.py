"""Шаблоны сообщений Telegram (ТЗ 8.8.4).

Нейтрально по роду. Кыргызские тексты — черновик.

Остальные виды тревог (SOS, напоминания, геозона, отметка) добавляет задача 4.3.
"""

from __future__ import annotations

from app.i18n.findings import Lang
from app.i18n.signals import LEVELS, reason_text

TEMPLATES: dict[Lang, dict[str, str]] = {
    "ru": {
        "acute_change": (
            "🚑 {name}: отмечено внезапное ухудшение. "
            "Это может быть острое состояние (инфекция, обезвоживание, лекарства) — "
            "обратитесь к врачу сегодня. При сильной сонливости, высокой температуре "
            "или если человек не отвечает — вызовите скорую 103."
        ),
        "observation_flag": (
            "📋 {name}: по наблюдениям семьи заметны изменения ({what}). Откройте «Что делать дальше»."
        ),
        "signal_level_up": "🔔 {name}: {level}. {what}. Подробнее — в кабинете, «Что делать дальше».",
    },
    "ky": {
        "acute_change": (
            "🚑 {name}: кескин начарлоо белгиленди. Бул курч абал болушу мүмкүн (инфекция, суусуздануу, "
            "дарылар) — бүгүн эле дарыгерге кайрылыңыз. Абдан уйкусураса, ысыгы жогору болсо "
            "же адам жооп бербесе — 103 тез жардам чакырыңыз."
        ),
        "observation_flag": (
            "📋 {name}: үй-бүлөнүн байкоолору боюнча өзгөрүүлөр байкалат ({what}). "
            "«Мындан ары эмне кылуу керек» бөлүмүн ачыңыз."
        ),
        "signal_level_up": (
            "🔔 {name}: {level}. {what}. Кенен маалымат — кабинетте, «Мындан ары эмне кылуу керек»."
        ),
    },
}


def render(lang: Lang, template: str, *, name: str, params: dict) -> str:
    """Текст сообщения; `params.reasons` — причины сигналов, `params.level` — новый уровень."""
    reasons = params.get("reasons") or []
    what = "; ".join(reason_text(lang, r) for r in reasons)
    if template == "observation_flag":
        what = what[:1].lower() + what[1:]
    level = LEVELS[lang].get(params.get("level", ""), ("", ""))[0]
    return TEMPLATES[lang][template].format(name=name, what=what, level=level)
