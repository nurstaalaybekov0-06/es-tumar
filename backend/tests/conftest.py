from __future__ import annotations

import os
from collections.abc import AsyncIterator, Callable
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

from app.config import Settings
from app.main import create_app


def _test_database_url() -> str | None:
    url = os.environ.get("TEST_DATABASE_URL")
    if url:
        return url
    env_file = Path(__file__).resolve().parents[1] / ".env"
    if env_file.exists():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            if line.startswith("TEST_DATABASE_URL="):
                return line.split("=", 1)[1].strip() or None
    return None


TEST_DATABASE_URL = _test_database_url()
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


async def _client_for(app: FastAPI) -> AsyncIterator[httpx.AsyncClient]:
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            yield client


@pytest.fixture
async def client_factory() -> AsyncIterator[Callable[[FastAPI], object]]:
    """Фабрика клиентов: `async with client_factory(app) as c`."""
    import contextlib

    @contextlib.asynccontextmanager
    async def factory(app: FastAPI) -> AsyncIterator[httpx.AsyncClient]:
        async for client in _client_for(app):
            yield client

    yield factory


@pytest.fixture
async def client() -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(make_settings())
    async for c in _client_for(app):
        yield c
