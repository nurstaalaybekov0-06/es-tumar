"""Задача 3.12: демо-данные `seed_demo` (ТЗ 8.13) на тестовой БД."""

from __future__ import annotations

import time as clock
from collections.abc import AsyncIterator
from datetime import UTC, datetime

import pytest
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.scripts.seed_demo import LocalAuthAdmin, seed_demo
from tests.api.test_recipients import sql

NOW = datetime(2026, 11, 30, 9, 0, tzinfo=UTC)  # 15:00 в Бишкеке


@pytest.fixture
async def maker(clean_db: str) -> AsyncIterator[tuple[async_sessionmaker[AsyncSession], str]]:
    engine = create_async_engine(clean_db)
    try:
        yield async_sessionmaker(engine, expire_on_commit=False), clean_db
    finally:
        await engine.dispose()


async def run(maker: async_sessionmaker[AsyncSession], reset: bool = False):
    return await seed_demo(
        maker, email="demo@es.kg", password="x", days=120, reset=reset, admin=LocalAuthAdmin(), now=NOW
    )


async def test_demo_scenario(maker) -> None:
    sessionmaker, url = maker
    started = clock.monotonic()
    result = await run(sessionmaker)
    assert result.created and clock.monotonic() - started < 60
    rid = result.recipient_id

    totals = await sql(
        url, "select total from clock_tests where recipient_id = :r order by created_at", r=rid
    )
    assert [t for (t,) in totals] == [10, 10, 9, 8, 6]

    kinds = {k for (k,) in await sql(url, "select distinct kind from alerts where recipient_id = :r", r=rid)}
    assert {"decline", "clock_drop", "fall", "geofence_exit", "geofence_return", "missed_reminder"} <= kinds

    today = await sql(
        url, "select value from index_snapshots where recipient_id = :r order by day desc limit 1", r=rid
    )
    assert 75 <= today[0][0] <= 88, today

    iq = await sql(
        url,
        "select round(score::numeric, 2), flags from questionnaires "
        "where recipient_id = :r and kind = 'iqcode16' order by created_at",
        r=rid,
    )
    assert [float(s) for s, _ in iq] == [3.06, 3.25, 3.44]
    assert "iqcode_threshold" in iq[-1][1]

    level, signals = (
        await sql(url, "select signal_level, signals from care_recipients where id = :r", r=rid)
    )[0]
    assert level == "visit"
    statuses = {k: v["status"] for k, v in signals["sources"].items()}
    assert statuses == {"tests": "warn", "observations": "warn", "daily_life": "warn", "mood": "ok"}


async def test_rerun_without_reset_keeps_data_and_reset_recreates(maker) -> None:
    sessionmaker, url = maker
    first = await run(sessionmaker)
    again = await run(sessionmaker)
    assert not again.created and again.recipient_id == first.recipient_id
    recreated = await run(sessionmaker, reset=True)
    assert recreated.created and recreated.recipient_id != first.recipient_id
    counts = await sql(url, "select count(*) from care_recipients")
    assert counts == [(1,)]
    tests = await sql(url, "select count(*) from clock_tests")
    assert tests == [(5,)]
    profiles = await sql(url, "select full_name, locale from profiles")
    assert profiles == [("Нурлан (демо)", "ru")]
