"""Помощники для интеграционных тестов с БД."""

from __future__ import annotations

from pathlib import Path

from alembic.config import Config

BACKEND_DIR = Path(__file__).resolve().parents[1]

EXPECTED_TABLES = {
    "profiles",
    "care_recipients",
    "care_circle_members",
    "invites",
    "pairing_codes",
    "devices",
    "push_subscriptions",
    "relatives",
    "reminders",
    "reminder_events",
    "sessions",
    "clock_tests",
    "speech_tests",
    "game_results",
    "index_snapshots",
    "baselines",
    "alerts",
    "location_pings",
    "telegram_links",
    "telegram_link_tokens",
    "doctor_shares",
    "questionnaires",
    "journal_entries",
    "id_cards",
    "id_card_scans",
    "family_messages",
    "album_items",
    "digit_samples",
}


def alembic_config(database_url: str) -> Config:
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    cfg.attributes["database_url"] = database_url
    cfg.attributes["configure_logger"] = False
    return cfg
