"""Задача 3.2: индекс в БД — снимок после результата, исключённые сессии, пересборка нормы.

ТЗ 8.6.3–8.6.4.
"""

from __future__ import annotations

import json
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import httpx
import pytest

from app.api.public import get_recognizer
from app.main import create_app
from app.ratelimit import limiter
from app.services.clock.recognizer import LabelHintRecognizer
from tests.api.conftest import client_for
from tests.api.test_recipients import FakeStorage, sql
from tests.api.test_sessions import device_for
from tests.auth import auth_header, verifier
from tests.conftest import make_settings

OWNER = uuid.uuid4()
NOW = datetime.now(UTC)


@pytest.fixture
async def env(clean_db: str) -> AsyncIterator[tuple[httpx.AsyncClient, str]]:
    limiter.reset()
    app = create_app(make_settings(DATABASE_URL=clean_db))
    app.state.token_verifier = verifier()
    app.state.storage = FakeStorage()
    app.dependency_overrides[get_recognizer] = LabelHintRecognizer
    async with app.router.lifespan_context(app), client_for(app) as c:
        yield c, clean_db


GAME_SQL = (
    "insert into game_results (recipient_id, session_id, game, counts_for_index, metrics, started_at, "
    "finished_at, local_day) values (:r, :s, :g, true, cast(:m as jsonb), :t, :t, :d)"
)
CLOCK_SQL = (
    "insert into clock_tests (recipient_id, raw, total, contour, numbers, hands, level, findings, process, "
    "detected, model_version, created_at) values (:r, '{}', :t, 2, 4, 4, 'ok', '[]', "
    "cast(:p as jsonb), '{}', 'test', :c)"
)


def day_games(i: int, span: int) -> list[tuple[str, dict]]:
    sequence = {
        "span": span + (i % 2),
        "errors": 0,
        "mean_inter_tap_ms": 800 + 10 * (i % 3),
        "duration_ms": 60000,
    }
    trail = {
        "duration_ms": 40000 + 500 * (i % 3),
        "errors": 0,
        "mean_inter_tap_ms": 3000,
        "layout_id": i % 10,
    }
    return [("sequence", sequence), ("trail", trail)]


async def history(url: str, rid: str, days: int = 30, session_id: str | None = None, span: int = 5) -> None:
    """Игры за прошлые дни (первые попытки) и два теста часов — личная норма готова."""
    for i in range(days, 0, -1):
        moment = NOW - timedelta(days=i)
        for game, metrics in day_games(i, span):
            params = {
                "r": rid,
                "s": session_id,
                "g": game,
                "m": json.dumps(metrics),
                "t": moment,
                "d": moment.date(),
            }
            await sql(url, GAME_SQL, **params)
    for i, total in ((days, 10), (days - 20, 10)):
        moment = NOW - timedelta(days=i)
        await sql(url, CLOCK_SQL, r=rid, t=total, p=json.dumps({"total_time_s": 90}), c=moment)


async def new_game(c: httpx.AsyncClient, h: dict[str, str], span: int) -> httpx.Response:
    body = {
        "game": "sequence",
        "metrics": {"span": span, "errors": 0, "mean_inter_tap_ms": 810, "duration_ms": 60000},
        "started_at": NOW.isoformat(),
        "finished_at": NOW.isoformat(),
    }
    return await c.post("/api/device/games", headers=h, json=body)


async def test_snapshot_after_new_result(env) -> None:
    c, url = env
    rid, h = await device_for(c, OWNER)
    await history(url, rid)
    assert (await new_game(c, h, span=5)).status_code == 201
    snap = await sql(
        url, "select value, baseline_ready, domains from index_snapshots where recipient_id = :r", r=rid
    )
    assert len(snap) == 1
    value, ready, domains = snap[0]
    assert ready is True and 85 <= value <= 115
    assert {"memory", "speed", "visuospatial"} <= set(domains)
    frozen = await sql(
        url, "select metric_key from baselines where recipient_id = :r and status = 'frozen'", r=rid
    )
    assert {"seq_span", "seq_rt_log", "trail_duration_log", "clock_total"} <= {k for (k,) in frozen}


async def test_excluded_session_results_do_not_count(env) -> None:
    c, url = env
    rid, h = await device_for(c, OWNER)
    await history(url, rid)
    await new_game(c, h, span=5)
    before = (await sql(url, "select value from index_snapshots where recipient_id = :r", r=rid))[0][0]
    # Сессия с плохим самочувствием: результаты сохраняются, но в индекс не идут (ТЗ 8.22).
    sid = (
        await c.post("/api/device/sessions", headers=h, json={"kind": "daily", "context": {"feeling": "bad"}})
    ).json()
    await sql(url, "delete from game_results where local_day = :d", d=NOW.astimezone().date())
    body = {
        "game": "trail",
        "session_id": sid["session_id"],
        "started_at": NOW.isoformat(),
        "finished_at": NOW.isoformat(),
        "metrics": {"duration_ms": 900000, "errors": 30, "mean_inter_tap_ms": 60000, "layout_id": 1},
    }
    assert (await c.post("/api/device/games", headers=h, json=body)).status_code == 201
    after = (await sql(url, "select value from index_snapshots where recipient_id = :r", r=rid))[0][0]
    assert abs(after - before) <= 3  # огромное время trail из исключённой сессии не обвалило индекс


async def test_baseline_reset_owner_only(env) -> None:
    c, url = env
    rid, h = await device_for(c, OWNER)
    await history(url, rid)
    await new_game(c, h, span=5)
    member = uuid.uuid4()
    await sql(
        url,
        "insert into care_circle_members (recipient_id, user_id, role) values (:r, :u, 'member')",
        r=rid,
        u=member,
    )
    assert (
        await c.post(f"/api/recipients/{rid}/baseline/reset", headers=auth_header(member))
    ).status_code == 403
    assert (
        await c.post(f"/api/recipients/{rid}/baseline/reset", headers=auth_header(uuid.uuid4()))
    ).status_code == 404
    resp = await c.post(f"/api/recipients/{rid}/baseline/reset", headers=auth_header(OWNER))
    assert resp.status_code == 204
    # Норма собирается заново из данных после сброса — их пока нет.
    assert await sql(
        url, "select count(*) from baselines where recipient_id = :r and status = 'frozen'", r=rid
    ) == [(0,)]
    snap = await sql(url, "select value, baseline_ready from index_snapshots where recipient_id = :r", r=rid)
    assert snap == [(None, False)]
