"""Тексты сигналов и Telegram: ru и ky с одинаковыми ключами, все коды причин переведены."""

from __future__ import annotations

from app.i18n.signals import LEVELS, REASONS, SOURCES, reason_text
from app.i18n.telegram import TEMPLATES, render
from app.services.signals import LEVELS as LEVEL_KEYS
from app.services.signals import SOURCES as SOURCE_KEYS

REASON_CODES = {
    "decline",
    "clock_drop",
    "iqcode_threshold",
    "iqcode_rise",
    "iadl_loss",
    "journal_memory",
    "journal_got_lost",
    "journal_not_recognized",
    "journal_unusual_behavior",
    "medication_adherence",
    "geofence_night",
    "lost",
    "lost_found",
    "checkin_missed",
    "falls",
    "gds",
    "journal_mood_change",
}


def test_keys_match_in_both_languages() -> None:
    for texts in (LEVELS, SOURCES, REASONS, TEMPLATES):
        assert set(texts["ru"]) == set(texts["ky"])
    assert set(LEVELS["ru"]) == set(LEVEL_KEYS)
    assert set(SOURCES["ru"]) == set(SOURCE_KEYS)
    assert set(REASONS["ru"]) == REASON_CODES


def test_reason_params_are_filled() -> None:
    reason = {"code": "iadl_loss", "params": {"areas": ["medication", "money"]}}
    assert reason_text("ru", reason) == "Стало труднее без помощи: приём лекарств, деньги"
    assert reason_text("ru", {"code": "medication_adherence", "params": {"percent": 72}}).endswith(
        "72% случаев за 30 дней"
    )
    assert reason_text("ky", {"code": "gds", "params": {"score": 7.0}}) == "Маанай суроонамасы: 7 упай"
    for lang in ("ru", "ky"):
        for code in REASON_CODES:
            text = reason_text(
                lang, {"code": code, "params": {"count": 3, "percent": 70, "score": 3.5, "areas": ["money"]}}
            )
            assert "{" not in text


def test_templates_render_without_placeholders() -> None:
    params = {"level": "visit", "reasons": [{"code": "decline", "params": {}}]}
    for lang in ("ru", "ky"):
        for template in TEMPLATES[lang]:
            text = render(lang, template, name="Апа", params=params)
            assert "Апа" in text and "{" not in text
