"""Тексты сигналов и Telegram: ru и ky с одинаковыми ключами, все коды причин переведены."""

from __future__ import annotations

import logging

from app.i18n.signals import LEVELS, REASONS, SOURCES, reason_text
from app.i18n.telegram import TEMPLATES, render
from app.services.signals import LEVELS as LEVEL_KEYS
from app.services.signals import SOURCES as SOURCE_KEYS
from app.services.telegram import LogTelegramSender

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
    assert reason_text("ky", {"code": "gds", "params": {"score": 7.0}}) == (
        "Маанай суроонамасы: маанайдын төмөндөшүнүн белгилери болушу мүмкүн (7)"
    )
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


def test_signal_notifications_are_gender_neutral_and_include_context_for_decline() -> None:
    for lang, context in (
        ("ru", "сон, самочувствие, лекарства и стресс"),
        ("ky", "уйку, ден соолук, дарылар"),
    ):
        reasons = [{"code": key} for key in ("decline", "journal_got_lost", "journal_not_recognized", "lost")]
        text = render(lang, "signal_level_up", name="Апа", params={"level": "visit", "reasons": reasons})
        assert context in text
        assert all(ending not in text for ending in ("(а)", "(ась)", "диагноз", "деменция"))


async def test_telegram_off_logs_send_without_personal_data(caplog) -> None:
    with caplog.at_level(logging.INFO, logger="app.services.telegram"):
        sender = LogTelegramSender()
        await sender.send_message(123456789, "Апа: 📍 42.87, 74.59")
        await sender.send_location(123456789, 42.87, 74.59)
        await sender.send_document(123456789, "Апа.pdf", b"PDF")
    assert caplog.messages == [
        "TELEGRAM_OFF message",
        "TELEGRAM_OFF location",
        "TELEGRAM_OFF document (3 bytes)",
    ]
