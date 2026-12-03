"""PDF-отчёт без БД: вёрстка из `ReportData`, рисунок часов, тексты ru/ky (ТЗ 8.11, 15.2 «PDF»)."""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from io import BytesIO

import pytest
from PIL import Image
from pypdf import PdfReader

from app.i18n import report as texts
from app.i18n.findings import Lang
from app.models.enums import JOURNAL_KINDS, SUPPORT_LEVELS
from app.schemas.signals import SignalReasonOut, SignalSourceOut, SignalsOut
from app.services.clock.synthetic import ClockSpec, make_clock
from app.services.index.registry import DOMAINS
from app.services.observations import config as obs_config
from app.services.pdf.clock_render import render_clock, thumbnail_ok
from app.services.pdf.report import render_report
from app.services.report import config
from app.services.report.data import (
    CheckRow,
    ClockRow,
    EventRow,
    IndexPoint,
    JournalRow,
    MedicationRow,
    ModeChange,
    Person,
    QuestionnaireRow,
    ReportData,
    SpeechRow,
    WeekAdherence,
    weekly_medians,
)

NOW = datetime(2026, 11, 30, 9, 0, tzinfo=UTC)
END = date(2026, 11, 30)


def pdf_text(data: bytes) -> list[str]:
    return [page.extract_text() for page in PdfReader(BytesIO(data)).pages]


def clock_raw(missing: tuple[int, ...] = ()) -> tuple[dict, dict]:
    clock = make_clock(ClockSpec(missing=frozenset(missing)))
    raw = clock.model_dump(mode="json")
    detected = {
        "circle": {"cx": 180, "cy": 180, "r": 140, "fitted": True},
        "missing": list(missing),
        "expected_positions": [{"n": n, "x": 180.0, "y": 60.0} for n in range(1, 13)],
    }
    return raw, detected


def sample(lang: Lang = "ru", *, education_years: int | None = 10, empty: bool = False) -> ReportData:
    signals = SignalsOut(
        level="visit",
        title="Стоит записаться к врачу",
        text="",
        computed_at=NOW,
        sources=[
            SignalSourceOut(
                key="tests",
                status="warn",
                title="Тесты",
                reasons=[
                    SignalReasonOut(code="clock_drop", date=END, strong=False, text="Ошибки в тесте часов")
                ],
            ),
            SignalSourceOut(key="mood", status="ok", title="Настроение", reasons=[]),
        ],
        acute_since=None,
        acute_window_until=None,
    )
    data = ReportData(
        person=Person(
            full_name="Бурул Тестова",
            display_name="Апа",
            birth_year=1952,
            education_years=education_years,
            reads_writes=True,
            wears_glasses=True,
            hearing_aid=False,
            support_level="independent",
            timezone="Asia/Bishkek",
        ),
        lang=lang,
        start=END - timedelta(days=89),
        end=END,
        generated_at=NOW,
        signals=signals,
        education_limited=education_years is not None and education_years < 5,
    )
    if empty:
        return data
    iq = {k: 3 for k in obs_config.IQCODE_ITEMS}
    data.iqcode = [
        QuestionnaireRow("iqcode16", NOW - timedelta(days=80), 3.06, True, (), iq),
        QuestionnaireRow(
            "iqcode16", NOW - timedelta(days=5), 3.44, True, ("iqcode_threshold",), iq | {"2": 5, "3": "dk"}
        ),
    ]
    iadl = dict.fromkeys(obs_config.IADL_AREAS, "self")
    data.iadl = [
        QuestionnaireRow("iadl8", NOW - timedelta(days=80), 8, True, (), iadl),
        QuestionnaireRow(
            "iadl8",
            NOW - timedelta(days=5),
            6,
            True,
            (),
            iadl | {"money": "full_help", "medication": "light_help"},
        ),
    ]
    data.gds = [QuestionnaireRow("gds15", NOW - timedelta(days=20), 3, True, (), {})]
    data.journal = [
        JournalRow(kind, NOW - timedelta(days=i * 3), "Спросила <дважды> & забыла" if i == 0 else None)
        for i, kind in enumerate([*JOURNAL_KINDS, "repeats_questions", "repeats_questions"])
    ]
    data.acute_days = [END - timedelta(days=10)]
    data.events = [
        EventRow(kind, NOW - timedelta(days=i)) for i, kind in enumerate([*config.EVENT_KINDS, "card_view"])
    ]
    med = MedicationRow(
        "medication",
        "Утренние",
        None,
        (("Донепезил", "5 мг"), ("Аспирин", None)),
        ("08:00",),
        (1, 2, 3, 4, 5, 6, 7),
        True,
    )
    data.medications = [med]
    data.reminders = [med, MedicationRow("water", "Вода", None, (), ("12:00", "16:00"), (1, 3, 5), False)]
    data.adherence_week, data.adherence_month = 71, 80
    data.adherence_weeks = [WeekAdherence(END - timedelta(days=7 * i), 5, 2) for i in range(3, 0, -1)]
    data.index = [
        IndexPoint(
            data.start + timedelta(days=i), 100 - i / 5, {d: {"z": -i / 60, "label": "x"} for d in DOMAINS}
        )
        for i in range(90)
    ]
    data.mode_changes = [ModeChange(END - timedelta(days=30), "supported")]
    raw, detected = clock_raw()
    raw_missing, detected_missing = clock_raw((4, 9))
    data.clock = [
        ClockRow(
            NOW - timedelta(days=60),
            10,
            2,
            4,
            4,
            "ok",
            ({"code": "NUMBERS_OK", "params": {}},),
            raw,
            detected,
        ),
        ClockRow(
            NOW - timedelta(days=2),
            6,
            2,
            2,
            2,
            "concern",
            ({"code": "NUMBERS_MISSING", "params": {"numbers": [4, 9]}},),
            raw_missing,
            detected_missing,
        ),
    ]
    data.checks = [
        CheckRow(END - timedelta(days=2), "orientation", 3, 5, ("season", "part_of_day")),
        CheckRow(END - timedelta(days=2), "recall", 2, 3),
        CheckRow(END - timedelta(days=2), "animals", 14, None),
    ]
    data.speech = [
        SpeechRow(
            NOW - timedelta(days=2),
            "ok",
            {"word_count": 80, "wpm": 95.5, "mattr": 0.71},
            "Во дворе дети " * 60,
        )
    ]
    data.game_weeks = weekly_medians(
        [("sequence", END - timedelta(days=i), {"span": 5}) for i in range(14)]
        + [("pairs", END, {"efficiency": 0.8}), ("trail", END, {"duration_ms": 41000})]
    )
    return data


def test_report_ru_has_summary_first_and_all_sections() -> None:
    data = sample("ru")
    pdf = render_report(data)
    assert pdf.startswith(b"%PDF") and len(pdf) > 20_000
    pages = pdf_text(pdf)
    first = pages[0]
    for part in (
        "Эс",
        "Бурул Тестова",
        "1952",
        "Не являются медицинским диагнозом",
        "3.44",
        "Донепезил 5 мг",
        "Деньги",
    ):
        assert part in first, part
    assert "Повторяет одни и те же вопросы — 3 раза" in first
    assert "Отмечалось: 20.11" in first
    whole = "\n".join(pages)
    for key in (
        "s_events",
        "s_index",
        "s_clock",
        "s_checks",
        "s_speech",
        "s_games",
        "s_observations",
        "s_medications",
        "s_method",
    ):
        assert texts.TEXTS["ru"][key] in whole, key
    assert "Не хватает цифр 4 и 9" in whole
    assert "Спросила <дважды> & забыла" in whole  # заметка семьи экранирована, а не сломала вёрстку
    assert "время года" in whole and "MATTR" in whole


def test_report_ky_has_kyrgyz_letters() -> None:
    pdf = render_report(sample("ky"))
    whole = "\n".join(pdf_text(pdf))
    assert "Эс" in whole and texts.TEXTS["ky"]["s_method"] in whole
    for letter in "ңөү":
        assert letter in whole


def test_empty_report_and_low_education_note() -> None:
    pdf = render_report(sample("ru", education_years=3, empty=True))
    whole = "\n".join(pdf_text(pdf))
    for key in (
        "iqcode_none",
        "journal_none",
        "acute_no",
        "mood_none",
        "events_none",
        "index_none",
        "clock_none",
        "games_none",
    ):
        assert texts.TEXTS["ru"][key] in whole, key

    data = sample("ru", education_years=3)
    data.clock = [ClockRow(**{**data.clock[1].__dict__, "level": None})]
    whole = "\n".join(pdf_text(render_report(data)))
    assert "При небольшом опыте учёбы" in whole
    assert "Есть заметные ошибки" not in whole


def test_clock_render_draws_strokes_and_overlay() -> None:
    raw, detected = clock_raw((4,))
    png = render_clock(raw, detected)
    image = Image.open(BytesIO(png)).convert("RGB")
    assert image.size == (config.CLOCK_IMAGE_SIDE, config.CLOCK_IMAGE_SIDE)
    pixels = {color for _, color in image.getcolors(maxcolors=1 << 16) or []}
    assert (17, 17, 17) in pixels  # штрихи
    assert (192, 57, 43) in pixels  # пропущенная цифра
    assert thumbnail_ok(raw)
    assert not thumbnail_ok({"strokes": [{"phase": "contour", "undone": True, "points": [[1, 1, 0, 0.5]]}]})


@pytest.mark.parametrize(
    "table",
    texts.ALL_TEXTS,
)
def test_texts_have_same_keys(table: dict) -> None:
    assert set(table["ru"]) == set(table["ky"])
    assert all(v.strip() for lang in ("ru", "ky") for v in table[lang].values())


def test_every_kind_has_text() -> None:
    assert set(texts.JOURNAL_KINDS["ru"]) == set(JOURNAL_KINDS)
    assert set(texts.SUPPORT_LEVELS["ru"]) == set(SUPPORT_LEVELS)
    assert set(texts.EVENT_KINDS["ru"]) == {*config.EVENT_KINDS, "card_view"}
    assert set(texts.DOMAINS["ru"]) == set(DOMAINS)
    assert set(texts.IADL_ANSWERS["ru"]) == set(obs_config.IADL_ANSWERS)


def test_times_plural() -> None:
    assert [texts.times("ru", n) for n in (1, 2, 5, 11, 12, 21, 22, 25)] == [
        "раз",
        "раза",
        "раз",
        "раз",
        "раз",
        "раз",
        "раза",
        "раз",
    ]
    assert texts.times("ky", 3) == "жолу"
