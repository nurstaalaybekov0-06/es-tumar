"""Настройки приложения из переменных окружения (ТЗ 14.1)."""

from __future__ import annotations

from functools import lru_cache
from typing import Literal
from urllib.parse import urlsplit

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

LOCAL_DB_HOSTS = frozenset({"localhost", "127.0.0.1", "::1", ""})


def normalize_database_url(url: str) -> str:
    """Supabase отдаёт `postgresql://…`; SQLAlchemy async нужен драйвер asyncpg (ТЗ 14.2)."""
    url = url.strip()
    for prefix in ("postgresql+asyncpg://", "postgres://", "postgresql://"):
        if url.startswith(prefix):
            return "postgresql+asyncpg://" + url[len(prefix) :]
    return url


def database_connect_args(url: str) -> dict[str, object]:
    """SSL обязателен для Supabase; локальному Postgres без SSL он не нужен."""
    host = urlsplit(url).hostname or ""
    if host in LOCAL_DB_HOSTS or host.startswith("/"):
        return {}
    return {"ssl": "require"}


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    APP_ENV: Literal["dev", "prod", "test"] = "dev"
    DATABASE_URL: str = "postgresql+asyncpg://postgres@localhost:5432/es_dev"
    DATABASE_POOL_SIZE: int = 5

    SUPABASE_URL: str = ""
    SUPABASE_SECRET_KEY: str = ""
    SUPABASE_JWT_SECRET: str = ""
    STORAGE_BUCKET: str = "es-private"

    FRONTEND_ORIGINS: str = "http://localhost:5173"
    PUBLIC_FRONTEND_URL: str = "http://localhost:5173"
    PUBLIC_BACKEND_URL: str = "http://localhost:8000"

    GROQ_API_KEY: str = ""
    GROQ_STT_MODEL: str = "whisper-large-v3"
    GROQ_LLM_MODEL: str = "openai/gpt-oss-120b"

    TELEGRAM_BOT_TOKEN: str = ""
    TELEGRAM_BOT_USERNAME: str = ""
    TELEGRAM_MODE: Literal["webhook", "polling", "off"] = "off"
    TELEGRAM_WEBHOOK_SECRET: str = ""

    VAPID_PUBLIC_KEY: str = ""
    VAPID_PRIVATE_KEY: str = ""
    VAPID_SUBJECT: str = "mailto:team@example.com"

    CRON_SECRET: str = ""
    ENABLE_INTERNAL_SCHEDULER: bool = False
    DEMO_MODE: bool = False
    DEV_TOOLS: bool = False
    DEMO_PASSWORD: str = ""
    LOG_LEVEL: str = "INFO"

    @field_validator("DATABASE_URL")
    @classmethod
    def _normalize_db_url(cls, value: str) -> str:
        return normalize_database_url(value)

    @property
    def frontend_origins(self) -> list[str]:
        return [o.strip().rstrip("/") for o in self.FRONTEND_ORIGINS.split(",") if o.strip()]

    @property
    def database_connect_args(self) -> dict[str, object]:
        return database_connect_args(self.DATABASE_URL)


@lru_cache
def get_settings() -> Settings:
    return Settings()
