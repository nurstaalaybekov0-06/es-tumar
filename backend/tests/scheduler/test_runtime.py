"""Управление соединением и жизненный цикл планировщика без Postgres."""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from unittest.mock import AsyncMock, Mock

import pytest
from sqlalchemy.exc import DBAPIError

from app.main import create_app
from app.services import scheduler
from app.services.telegram import Outgoing, deliver
from tests.conftest import ClientFactory, make_settings


@pytest.mark.parametrize("disconnect", [False, True])
async def test_tick_releases_lock_and_never_reconnects(
    monkeypatch: pytest.MonkeyPatch, disconnect: bool
) -> None:
    conn = Mock(invalidated=False, scalar=AsyncMock(side_effect=[True, True]), commit=AsyncMock())
    session = Mock(rollback=AsyncMock())

    @asynccontextmanager
    async def connect() -> AsyncIterator[Mock]:
        yield conn

    @asynccontextmanager
    async def open_session() -> AsyncIterator[Mock]:
        yield session

    async def broken_step(*args: object) -> None:
        conn.invalidated = disconnect
        raise DBAPIError(None, None, RuntimeError("broken step"), connection_invalidated=disconnect)

    monkeypatch.setattr(scheduler, "create_events", broken_step)
    sessionmaker = Mock(side_effect=lambda **kwargs: open_session())
    with pytest.raises(DBAPIError):
        await scheduler.tick(Mock(connect=connect), sessionmaker, Mock(), datetime.now(UTC))
    sessionmaker.assert_called_once_with(bind=conn)
    session.rollback.assert_awaited_once()
    assert conn.scalar.await_count == (1 if disconnect else 2)


@pytest.mark.parametrize("enabled", [False, True])
async def test_lifespan_controls_scheduler(
    monkeypatch: pytest.MonkeyPatch, client_factory: ClientFactory, enabled: bool
) -> None:
    started = asyncio.Event()
    stopped = asyncio.Event()

    async def run(*args: object, **kwargs: object) -> None:
        started.set()
        try:
            await asyncio.Future()
        finally:
            stopped.set()

    monkeypatch.setattr("app.main.run_periodically", run)
    app = create_app(make_settings(ENABLE_INTERNAL_SCHEDULER=enabled))
    async with client_factory(app):
        if enabled:
            await asyncio.wait_for(started.wait(), timeout=1)
        else:
            assert not started.is_set()
    assert stopped.is_set() is enabled


async def test_cron_secret_without_database(
    monkeypatch: pytest.MonkeyPatch, client_factory: ClientFactory
) -> None:
    tick = AsyncMock(return_value=scheduler.TickStats())
    monkeypatch.setattr("app.api.internal.tick", tick)
    for configured in ("", "secret"):
        async with client_factory(create_app(make_settings(CRON_SECRET=configured))) as client:
            assert (await client.post("/api/internal/tick")).status_code == 401
            assert (
                await client.post("/api/internal/tick", headers={"X-Cron-Secret": "wrong"})
            ).status_code == 401
            result = await client.post("/api/internal/tick", headers={"X-Cron-Secret": "secret"})
            assert result.status_code == (200 if configured else 401)
            if configured:
                assert result.json()["locked"]
                assert "messages" not in result.json()
    tick.assert_awaited_once()


async def test_telegram_limits_concurrency_and_marks_successful_alerts() -> None:
    rid = uuid.uuid4()
    alert_id, failed_id = uuid.uuid4(), uuid.uuid4()
    chats = Mock()
    chats.tuples.return_value = [(rid, chat, "ru", "Апа") for chat in range(12)]
    session = Mock(execute=AsyncMock(side_effect=[chats, None]), commit=AsyncMock())
    active = maximum = 0
    sent: list[tuple[int, str]] = []

    async def send(chat_id: int, body: str) -> None:
        nonlocal active, maximum
        assert session.commit.await_count == 1
        active += 1
        maximum = max(maximum, active)
        await asyncio.sleep(0)
        active -= 1
        if "опросник" in body or chat_id == 0:
            raise RuntimeError("send failed")
        sent.append((chat_id, body))

    messages = [
        Outgoing(rid, "checkin_missed", alert_id=alert_id),
        Outgoing(rid, "iqcode_due", alert_id=failed_id),
    ]
    assert await deliver(session, Mock(send_message=send), messages) == len(sent) == 11
    assert maximum == 10
    update_alerts = session.execute.await_args.args[0]
    assert [alert_id] in update_alerts.compile().params.values()
    assert session.commit.await_count == 2
