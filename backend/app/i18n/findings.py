"""Тексты находок теста часов, уровней и пометок об образовании (ТЗ 8.1.7, 8.1.8, 11.4).

Фронт показывает готовый `text`; тот же словарь используется в PDF. Кыргызские тексты — черновики
(native speaker check needed). Ключи ru и ky должны совпадать — это проверяет тест.
"""

from __future__ import annotations

from typing import Any, Literal

Lang = Literal["ru", "ky"]
LANGS: tuple[Lang, ...] = ("ru", "ky")

# Шаблоны: {numbers} — список чисел словами («4 и 9»), {points_to}, {count}, {seconds}.
# Ключ с суффиксом `_one` выбирается, если в {numbers} одно число.
# _review: "native speaker check needed"
FINDINGS: dict[Lang, dict[str, str]] = {
    "ru": {
        "CONTOUR_OK": "Круг циферблата нарисован хорошо",
        "CONTOUR_NOT_CLOSED": "Круг не замкнут",
        "CONTOUR_DISTORTED": "Круг заметно искажён",
        "CONTOUR_MISSING": "Круг циферблата не нарисован",
        "CONTOUR_TOO_SMALL": "Круг нарисован очень маленьким",
        "NUMBERS_OK": "Все цифры на своих местах",
        "NUMBERS_MISSING": "Не хватает цифр {numbers}",
        "NUMBERS_MISSING_one": "Не хватает цифры {numbers}",
        "NUMBERS_EXTRA": "Лишние знаки на циферблате: {count}",
        "NUMBERS_DUPLICATE": "Цифры {numbers} написаны несколько раз",
        "NUMBERS_DUPLICATE_one": "Цифра {numbers} написана несколько раз",
        "NUMBERS_UNREADABLE": "Неразборчивых знаков на циферблате: {count}",
        "NUMBERS_MISPLACED": "Цифры {numbers} стоят не на своих местах",
        "NUMBERS_MISPLACED_one": "Цифра {numbers} стоит не на своём месте",
        "NUMBERS_OUTSIDE": "Цифры {numbers} вынесены за круг",
        "NUMBERS_OUTSIDE_one": "Цифра {numbers} вынесена за круг",
        "NUMBERS_CCW": "Цифры расставлены против часовой стрелки",
        "NUMBERS_CROWDED": "Цифры собраны на одной стороне циферблата",
        "NUMBERS_CENTER_CROWDED": "Цифры {numbers} стоят слишком близко к центру",
        "NUMBERS_CENTER_CROWDED_one": "Цифра {numbers} стоит слишком близко к центру",
        "HANDS_OK": "Стрелки показывают 11:10",
        "HANDS_NONE": "Стрелки не нарисованы",
        "HANDS_ONE": "Нарисована только одна стрелка",
        "HANDS_MANY": "Нарисовано слишком много стрелок",
        "HANDS_EXTRA": "Есть лишняя стрелка",
        "HANDS_DIGITAL": "Время записано цифрами вместо стрелок",
        "HANDS_SIZE_EQUAL": "Минутная стрелка должна быть заметно длиннее часовой",
        "HAND_HOUR_WRONG": "Часовая стрелка указывает на {points_to}, а должна — чуть дальше 11",
        "HAND_MINUTE_WRONG": "Минутная стрелка указывает на {points_to}, а должна — на 2",
        "HAND_MINUTE_AT_10": "Минутная стрелка указывает на 10. По заданию она должна указывать на 2",
        "PROCESS_LONG_HANDS_LATENCY": "Перед рисованием стрелок была долгая пауза (около {seconds} с)",
        "PROCESS_SLOW": "На рисунок ушло много времени (около {seconds} с)",
        "PROCESS_MANY_CORRECTIONS": "Много исправлений во время рисования ({count})",
        "PROCESS_MANY_PAUSES": "Много долгих пауз во время рисования ({count})",
    },
    "ky": {
        "CONTOUR_OK": "Сааттын тегереги жакшы тартылган",
        "CONTOUR_NOT_CLOSED": "Тегерек туюкталган эмес",
        "CONTOUR_DISTORTED": "Тегерек байкаларлык кыйшайган",
        "CONTOUR_MISSING": "Сааттын тегереги тартылган эмес",
        "CONTOUR_TOO_SMALL": "Тегерек өтө кичине тартылган",
        "NUMBERS_OK": "Бардык сандар өз ордунда",
        "NUMBERS_MISSING": "{numbers} сандары жетишпейт",
        "NUMBERS_MISSING_one": "{numbers} саны жетишпейт",
        "NUMBERS_EXTRA": "Саатта ашыкча белгилер бар: {count}",
        "NUMBERS_DUPLICATE": "{numbers} сандары бир нече жолу жазылган",
        "NUMBERS_DUPLICATE_one": "{numbers} саны бир нече жолу жазылган",
        "NUMBERS_UNREADABLE": "Окулбай калган белгилер: {count}",
        "NUMBERS_MISPLACED": "{numbers} сандары өз ордунда эмес",
        "NUMBERS_MISPLACED_one": "{numbers} саны өз ордунда эмес",
        "NUMBERS_OUTSIDE": "{numbers} сандары тегеректен сыртта",
        "NUMBERS_OUTSIDE_one": "{numbers} саны тегеректен сыртта",
        "NUMBERS_CCW": "Сандар саат жебесине каршы жайгаштырылган",
        "NUMBERS_CROWDED": "Сандар сааттын бир тарабына топтолгон",
        "NUMBERS_CENTER_CROWDED": "{numbers} сандары борборго өтө жакын",
        "NUMBERS_CENTER_CROWDED_one": "{numbers} саны борборго өтө жакын",
        "HANDS_OK": "Жебелер 11:10ду көрсөтүп турат",
        "HANDS_NONE": "Жебелер тартылган эмес",
        "HANDS_ONE": "Бир гана жебе тартылган",
        "HANDS_MANY": "Жебелер өтө көп тартылган",
        "HANDS_EXTRA": "Ашыкча жебе бар",
        "HANDS_DIGITAL": "Убакыт жебе менен эмес, сан менен жазылган",
        "HANDS_SIZE_EQUAL": "Мүнөт жебеси саат жебесинен кыйла узун болушу керек",
        "HAND_HOUR_WRONG": "Саат жебеси {points_to} санын көрсөтүп турат, ал эми 11ден бир аз өтүшү керек",
        "HAND_MINUTE_WRONG": "Мүнөт жебеси {points_to} санын көрсөтүп турат, ал эми 2 санын көрсөтүшү керек",
        "HAND_MINUTE_AT_10": "Мүнөт жебеси 10ду көрсөтүп турат. Тапшырма боюнча ал 2ни көрсөтүшү керек",
        "PROCESS_LONG_HANDS_LATENCY": (
            "Жебелерди тартууга чейин узак тыныгуу болду (болжол менен {seconds} сек)"
        ),
        "PROCESS_SLOW": "Сүрөт тартууга көп убакыт кетти (болжол менен {seconds} сек)",
        "PROCESS_MANY_CORRECTIONS": "Тартуу учурунда көп оңдоолор болду ({count})",
        "PROCESS_MANY_PAUSES": "Тартуу учурунда көп узак тыныгуулар болду ({count})",
    },
}

LEVEL_TEXTS: dict[Lang, dict[str, str]] = {
    "ru": {
        "ok": "Ошибок почти нет",
        "attention": "Есть небольшие неточности. Стоит повторить тест через месяц",
        "concern": "Есть заметные ошибки. Рекомендуем обсудить результат с врачом",
        "education_low": (
            "При небольшом опыте учёбы этот тест часто даёт заниженный результат. "
            "Ориентируйтесь на изменения по сравнению с прошлыми рисунками этого же человека"
        ),
        "education_unknown": "Результат зависит от образования",
    },
    "ky": {
        "ok": "Каталар дээрлик жок",
        "attention": "Бир аз так эместиктер бар. Тестти бир айдан кийин кайталаган жакшы",
        "concern": "Байкаларлык каталар бар. Жыйынтыкты дарыгер менен талкуулоону сунуштайбыз",
        "education_low": (
            "Окуу тажрыйбасы аз болгондо бул тест көп учурда төмөн жыйынтык берет. "
            "Ушул эле адамдын мурунку сүрөттөрүнө салыштырмалуу өзгөрүүлөргө көңүл буруңуз"
        ),
        "education_unknown": "Жыйынтык билимге жараша болот",
    },
}

_AND = {"ru": "и", "ky": "жана"}


def format_numbers(numbers: list[int], lang: Lang) -> str:
    """[4, 9] → «4 и 9»; [4, 5, 9] → «4, 5 и 9»."""
    items = [str(n) for n in numbers]
    if len(items) <= 1:
        return "".join(items)
    return f"{', '.join(items[:-1])} {_AND[lang]} {items[-1]}"


def render_finding(code: str, params: dict[str, Any], lang: Lang) -> str:
    texts = FINDINGS[lang]
    values = dict(params)
    key = code
    if "numbers" in params:
        numbers = list(params["numbers"])
        values["numbers"] = format_numbers(numbers, lang)
        if len(numbers) == 1 and f"{code}_one" in texts:
            key = f"{code}_one"
    template = texts.get(key)
    if template is None:
        return code
    return template.format(**values)


def level_text(key: str, lang: Lang) -> str:
    return LEVEL_TEXTS[lang][key]
