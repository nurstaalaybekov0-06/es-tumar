"""Настройки приложения из переменных окружения (ТЗ 14.1)."""

from __future__ import annotations

import os
from functools import lru_cache
from ipaddress import ip_address
from typing import Literal
from urllib.parse import urlsplit

from pydantic import AnyHttpUrl, Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError

POSTGRES_SCHEMES = frozenset({"postgres", "postgresql", "postgresql+asyncpg"})


def normalize_database_url(url: str) -> str:
    """Supabase отдаёт `postgresql://…`; SQLAlchemy async нужен драйвер asyncpg (ТЗ 14.2)."""
    scheme, separator, address = url.strip().partition("://")
    if not separator or scheme.lower() not in POSTGRES_SCHEMES:
        raise ValueError("DATABASE_URL must use PostgreSQL with asyncpg")

    normalized = f"postgresql+asyncpg://{address}"
    try:
        parsed = make_url(normalized)
    except (ArgumentError, ValueError):
        raise ValueError("Invalid DATABASE_URL") from None

    # sslmode используется в URL Postgres, а asyncpg принимает аргумент ssl.
    if "sslmode" in parsed.query:
        ssl = parsed.query.get("ssl", parsed.query["sslmode"])
        parsed = parsed.difference_update_query(["sslmode"]).update_query_dict({"ssl": ssl})
        return parsed.render_as_string(hide_password=False)
    return normalized


def _is_local_db_host(host: str) -> bool:
    if host.lower().rstrip(".") == "localhost" or host.startswith("/"):
        return True
    try:
        return ip_address(host).is_loopback
    except ValueError:
        return False


def database_connect_args(url: str) -> dict[str, object]:
    """SSL обязателен для Supabase; локальному Postgres без SSL он не нужен."""
    parsed = make_url(url)
    try:
        _, args = parsed.get_dialect()().create_connect_args(parsed)
    except (ArgumentError, ValueError):
        raise ValueError("Invalid DATABASE_URL hosts or ports") from None
    host = args.get("host")
    if not host:
        host = [
            spec if spec.startswith("/") else urlsplit(f"//{spec}").hostname
            for spec in os.environ.get("PGHOST", "").split(",")
        ]
    hosts = (host,) if isinstance(host, str) else host
    return {"ssl": "require"} if any(h and not _is_local_db_host(h) for h in hosts) else {}


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env", env_file_encoding="utf-8", extra="ignore", hide_input_in_errors=True
    )

    APP_ENV: Literal["dev", "prod", "test"] = "dev"
    DATABASE_URL: str = Field(default="postgresql+asyncpg://postgres@localhost:5432/es_dev", repr=False)
    DATABASE_POOL_SIZE: int = Field(default=5, gt=0)

    SUPABASE_URL: str = ""
    SUPABASE_SECRET_KEY: str = Field(default="", repr=False)
    SUPABASE_JWT_SECRET: str = Field(default="", repr=False)
    STORAGE_BUCKET: str = "es-private"

    FRONTEND_ORIGINS: str = "http://localhost:5173"
    PUBLIC_FRONTEND_URL: str = "http://localhost:5173"
    PUBLIC_BACKEND_URL: str = "http://localhost:8000"

    GROQ_API_KEY: str = Field(default="", repr=False)
    GROQ_STT_MODEL: str = ""
    GROQ_LLM_MODEL: str = ""

    TELEGRAM_BOT_TOKEN: str = Field(default="", repr=False)
    TELEGRAM_BOT_USERNAME: str = ""
    TELEGRAM_MODE: Literal["webhook", "polling", "off"] = "off"
    TELEGRAM_WEBHOOK_SECRET: str = Field(default="", repr=False)

    VAPID_PUBLIC_KEY: str = ""
    VAPID_PRIVATE_KEY: str = Field(default="", repr=False)
    VAPID_SUBJECT: str = "mailto:team@example.com"

    CRON_SECRET: str = Field(default="", repr=False)
    ENABLE_INTERNAL_SCHEDULER: bool = False
    DEMO_MODE: bool = False
    DEV_TOOLS: bool = False
    DEMO_PASSWORD: str = Field(default="", repr=False)
    LOG_LEVEL: str = "INFO"
    # Лимит запросов кабинета семьи на пользователя (ТЗ 12: все F-эндпоинты — 300 / мин).
    USER_RATE_LIMIT: str = "300/minute"

    @field_validator("DATABASE_URL")
    @classmethod
    def _normalize_db_url(cls, value: str) -> str:
        return normalize_database_url(value)

    @field_validator("FRONTEND_ORIGINS")
    @classmethod
    def _normalize_origins(cls, value: str) -> str:
        origins: list[str] = []
        for entry in value.split(","):
            origin = entry.strip()
            if not origin:
                continue
            try:
                parts = urlsplit(origin)
                if (
                    parts.scheme not in {"http", "https"}
                    or not parts.hostname
                    or parts.path not in {"", "/"}
                    or any(char in origin for char in "*@?#\\")
                    or any(char.isspace() for char in origin)
                ):
                    raise ValueError
                origins.append(str(AnyHttpUrl(origin)).removesuffix("/"))
            except ValueError:
                raise ValueError("FRONTEND_ORIGINS must contain explicit HTTP(S) origins") from None
        return ",".join(dict.fromkeys(origins))

    @property
    def frontend_origins(self) -> list[str]:
        return self.FRONTEND_ORIGINS.split(",") if self.FRONTEND_ORIGINS else []

    @property
    def database_connect_args(self) -> dict[str, object]:
        return database_connect_args(self.DATABASE_URL)


@lru_cache
def get_settings() -> Settings:
    return Settings()
