"""Фикстуры API-тестов: приложение, клиент, мигрированная и очищенная тестовая БД."""

from __future__ import annotations

from collections.abc import AsyncIterator

import httpx
import pytest
from alembic import command
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.config import database_connect_args
from app.models import Base
from app.ratelimit import limiter
from tests.conftest import TEST_DATABASE_URL, make_settings
from tests.db import alembic_config


@pytest.fixture(autouse=True)
def _reset_rate_limits() -> None:
    limiter.reset()


@pytest.fixture(scope="session")
def migrated_db() -> str:
    if TEST_DATABASE_URL is None:
        pytest.skip("TEST_DATABASE_URL не задан")
    command.upgrade(alembic_config(TEST_DATABASE_URL), "head")
    return TEST_DATABASE_URL


@pytest.fixture
async def clean_db(migrated_db: str) -> AsyncIterator[str]:
    """Пустые таблицы перед тестом."""
    engine = create_async_engine(migrated_db, connect_args=database_connect_args(migrated_db))
    tables = ", ".join(Base.metadata.tables)
    async with engine.begin() as conn:
        await conn.execute(text(f"truncate table {tables} restart identity cascade"))
    await engine.dispose()
    yield migrated_db


async def count_rows(url: str) -> dict[str, int]:
    engine = create_async_engine(url, connect_args=database_connect_args(url))
    out: dict[str, int] = {}
    async with engine.connect() as conn:
        for table in Base.metadata.tables:
            out[table] = (await conn.execute(text(f"select count(*) from {table}"))).scalar_one()
    await engine.dispose()
    return out


def client_for(app) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


__all__ = ["client_for", "count_rows", "make_settings"]
