from __future__ import annotations

import os
from collections.abc import AsyncIterator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from pathlib import Path

import httpx
import pytest
from dotenv import dotenv_values
from fastapi import FastAPI

from app.config import Settings, normalize_database_url
from app.main import create_app

type ClientFactory = Callable[[FastAPI], AbstractAsyncContextManager[httpx.AsyncClient]]


def _test_database_url(env_file: Path) -> str | None:
    url = os.environ.get("TEST_DATABASE_URL")
    if url is None and env_file.is_file():
        url = dotenv_values(env_file).get("TEST_DATABASE_URL")
    return normalize_database_url(url) if url else None


TEST_DATABASE_URL = _test_database_url(Path(__file__).resolve().parents[1] / ".env")
UNREACHABLE_DATABASE_URL = "postgresql+asyncpg://postgres:x@127.0.0.1:1/none"

requires_db = pytest.mark.skipif(TEST_DATABASE_URL is None, reason="TEST_DATABASE_URL не задан")


def make_settings(**overrides: object) -> Settings:
    base: dict[str, object] = {
        "APP_ENV": "test",
        "DATABASE_URL": TEST_DATABASE_URL or UNREACHABLE_DATABASE_URL,
        "FRONTEND_ORIGINS": "http://localhost:5173,https://es.example.app",
        "TELEGRAM_MODE": "off",
        "ENABLE_INTERNAL_SCHEDULER": False,
        "DEMO_MODE": False,
        "DEV_TOOLS": False,
    }
    base.update(overrides)
    return Settings(_env_file=None, **base)  # type: ignore[arg-type]


@pytest.fixture
def settings_factory() -> Callable[..., Settings]:
    return make_settings


@asynccontextmanager
async def _client_for(app: FastAPI) -> AsyncIterator[httpx.AsyncClient]:
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            yield client


@pytest.fixture
def client_factory() -> ClientFactory:
    """Фабрика клиентов: `async with client_factory(app) as c`."""
    return _client_for


@pytest.fixture
async def client() -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(make_settings())
    async with _client_for(app) as c:
        yield c
