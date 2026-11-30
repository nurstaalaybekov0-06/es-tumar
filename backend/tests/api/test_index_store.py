"""Задача 3.2: индекс в БД — снимок после результата, исключённые сессии, пересборка нормы.

ТЗ 8.6.3–8.6.4.
"""

from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, date, datetime, time, timedelta
from unittest.mock import Mock
from zoneinfo import ZoneInfo

import httpx
import pytest
from sqlalchemy import insert, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.api import device_sessions
from app.api.family import index as family_index
from app.api.family import sessions as family_sessions
from app.api.public import get_recognizer
from app.config import database_connect_args
from app.main import create_app
from app.models import ClockTest, ElderSession, GameResult, IndexSnapshot
from app.ratelimit import limiter
from app.services.clock.recognizer import LabelHintRecognizer
from app.services.index import store
from app.services.index.store import run_rules
from tests.api.conftest import client_for
from tests.api.test_recipients import FakeStorage, sql
from tests.api.test_sessions import attempt, device_for
from tests.auth import auth_header, verifier
from tests.conftest import make_settings

OWNER = uuid.uuid4()
NOW = datetime.now(UTC)
BISHKEK = ZoneInfo("Asia/Bishkek")
RULE_DAY = date(2025, 5, 1)
RULE_TIME = datetime.combine(RULE_DAY, time(20), tzinfo=BISHKEK)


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
                "d": moment.astimezone(BISHKEK).date(),
            }
            await sql(url, GAME_SQL, **params)
    for i, total in ((days, 10), (days - 20, 10)):
        moment = NOW - timedelta(days=i)
        await sql(url, CLOCK_SQL, r=rid, t=total, p=json.dumps({"total_time_s": 90}), c=moment)


async def new_game(
    c: httpx.AsyncClient, h: dict[str, str], span: int, at: datetime | None = None
) -> httpx.Response:
    timestamp = (at or datetime.now(UTC)).isoformat()
    body = {
        "game": "sequence",
        "metrics": {"span": span, "errors": 0, "mean_inter_tap_ms": 810, "duration_ms": 60000},
        "started_at": timestamp,
        "finished_at": timestamp,
    }
    return await c.post("/api/device/games", headers=h, json=body)


async def test_snapshot_after_new_result(env, monkeypatch) -> None:
    c, url = env
    rid, h = await device_for(c, OWNER)
    moment = datetime.now(UTC)
    monkeypatch.setattr(device_sessions, "datetime", Mock(wraps=datetime, **{"now.return_value": moment}))
    await history(url, rid)
    result = await new_game(c, h, span=5, at=moment)
    assert result.status_code == 201
    day = date.fromisoformat(result.json()["local_day"])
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
    # Повторная попытка обновляет тот же снимок и сохраняет первую игру дня.
    old_id = await sql(
        url, "select id from index_snapshots where recipient_id = :r and day = :d", r=rid, d=day
    )
    repeat = await new_game(c, h, span=9, at=moment)
    assert repeat.status_code == 201 and repeat.json()["counts_for_index"] is False
    assert await sql(url, "select id from index_snapshots where recipient_id = :r", r=rid) == old_id


async def test_excluded_session_results_do_not_count(env) -> None:
    c, url = env
    rid, h = await device_for(c, OWNER)
    await history(url, rid)
    result = await new_game(c, h, span=5)
    assert result.status_code == 201
    before = (await sql(url, "select value from index_snapshots where recipient_id = :r", r=rid))[0][0]
    # Сессия с плохим самочувствием: результаты сохраняются, но в индекс не идут (ТЗ 8.22).
    sid = (
        await c.post(
            "/api/device/sessions", headers=h, json={"kind": "screening", "context": {"feeling": "bad"}}
        )
    ).json()
    assert sid["excluded_from_index"] is True
    timestamp = datetime.now(UTC).isoformat()
    body = {
        "game": "trail",
        "session_id": sid["session_id"],
        "started_at": timestamp,
        "finished_at": timestamp,
        "metrics": {"duration_ms": 900000, "errors": 30, "mean_inter_tap_ms": 60000, "layout_id": 1},
    }
    assert (await c.post("/api/device/games", headers=h, json=body)).status_code == 201
    recall = await c.post(
        "/api/device/games", headers=h, json=attempt("recall", session_id=sid["session_id"])
    )
    assert recall.status_code == 201 and recall.json()["counts_for_index"] is True
    assert (
        await sql(
            url, "select n from baselines where recipient_id = :r and metric_key = 'recall_hits'", r=rid
        )
        == []
    )
    after = (await sql(url, "select value from index_snapshots where recipient_id = :r", r=rid))[0][0]
    assert after == before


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


async def test_run_rules_creates_one_decline_alert_and_respects_spam(env) -> None:
    c, url = env
    rid, _ = await device_for(c, OWNER)
    today = RULE_DAY
    for i in range(42):  # снижение: 55 дней нормы уже позади, последние 6 недель — с 100 до ~78
        await sql(
            url,
            "insert into index_snapshots (recipient_id, day, value, domains, metrics_used, baseline_ready) "
            "values (:r, :d, :v, '{}', '{}', true)",
            r=rid,
            d=today - timedelta(days=41 - i),
            v=100 - 22 * (i + 1) / 42,
        )
    engine = create_async_engine(url, connect_args=database_connect_args(url))
    maker = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
    async with maker() as s:
        first = await run_rules(s, uuid.UUID(rid), today)
        await s.commit()
        second = await run_rules(s, uuid.UUID(rid), today)
        await s.commit()
    await engine.dispose()
    assert [a.kind for a in first] == ["decline"]
    assert first[0].payload["rule"] in {"R1", "R2"}
    assert second == []  # защита от спама: не чаще раза в 14 дней
    assert await sql(
        url, "select count(*) from alerts where recipient_id = :r and kind = 'decline'", r=rid
    ) == [(1,)]


@pytest.fixture
async def rule_sessions(env) -> AsyncIterator[async_sessionmaker[AsyncSession]]:
    _, url = env
    engine = create_async_engine(url, connect_args=database_connect_args(url))
    try:
        yield async_sessionmaker(engine, expire_on_commit=False)
    finally:
        await engine.dispose()


async def test_reset_preserves_history_and_filters_delayed_results_across_two_resets(
    env, rule_sessions, monkeypatch
) -> None:
    c, url = env
    rid, h = await device_for(c, OWNER)
    reset_at = datetime(2026, 3, 9, 1, tzinfo=BISHKEK)
    today = reset_at.date()
    yesterday = today - timedelta(days=1)
    await sql(
        url,
        "update care_recipients set created_at = :t where id = :r",
        r=rid,
        t=reset_at - timedelta(days=60),
    )
    for offset in (40, 10):
        await sql(url, CLOCK_SQL, r=rid, t=10, p='{"total_time_s": 90}', c=reset_at - timedelta(days=offset))
    async with rule_sessions.begin() as s:
        for day in (yesterday, today):
            snap = await store.recompute_day(s, uuid.UUID(rid), day)
            assert snap is not None and snap.value == 100

    snapshot_query = (
        "select id, day, value, baseline_ready, domains, metrics_used from index_snapshots "
        "where recipient_id = :r order by day"
    )
    old, current = await sql(url, snapshot_query, r=rid)
    reset_clock = Mock(wraps=datetime, **{"now.return_value": reset_at})
    monkeypatch.setattr(family_index, "datetime", reset_clock)
    path = f"/api/recipients/{rid}/baseline/reset"
    owner = auth_header(OWNER)
    assert (await c.post(path, headers=owner)).status_code == 204
    cleared = (current.id, today, None, False, {}, {})
    assert await sql(url, snapshot_query, r=rid) == [old, cleared]

    device_clock = Mock(wraps=datetime, **{"now.return_value": reset_at + timedelta(minutes=10)})
    monkeypatch.setattr(device_sessions, "datetime", device_clock)
    late = await new_game(c, h, 9, at=reset_at - timedelta(hours=2))  # вчера по Бишкеку
    assert late.status_code == 201
    assert await sql(url, snapshot_query, r=rid) == [old, cleared]

    # Результат ровно на границе сброса не попадает в новую норму.
    await sql(url, CLOCK_SQL, r=rid, t=10, p='{"total_time_s": 90}', c=reset_at)
    for game, moment in (("orientation", reset_at), ("recall", reset_at + timedelta(minutes=1))):
        response = await c.post("/api/device/games", headers=h, json=attempt(game, at=moment))
        assert response.status_code == 201
    baseline_query = "select metric_key, status from baselines where recipient_id = :r order by metric_key"
    assert await sql(url, baseline_query, r=rid) == [("recall_hits", "provisional")]

    later = reset_at + timedelta(minutes=5)
    reset_clock.now.return_value = later
    assert (await c.post(path, headers=owner)).status_code == 204
    assert await sql(url, "select baseline_reset_at from care_recipients where id = :r", r=rid) == [(later,)]
    assert await sql(url, baseline_query, r=rid) == []
    assert await sql(url, snapshot_query, r=rid) == [old, cleared]


async def test_reset_rolls_back_if_writing_snapshot_fails(env, rule_sessions, monkeypatch) -> None:
    c, url = env
    rid, _ = await device_for(c, OWNER)
    now = datetime(2026, 3, 9, 1, tzinfo=BISHKEK)
    for offset in (40, 10):
        await sql(url, CLOCK_SQL, r=rid, t=10, p='{"total_time_s": 90}', c=now - timedelta(days=offset))
    async with rule_sessions.begin() as s:
        await store.recompute_day(s, uuid.UUID(rid), now.date())
    monkeypatch.setattr(family_index, "datetime", Mock(wraps=datetime, **{"now.return_value": now}))

    async def fail_save(*args: object) -> None:
        raise RuntimeError("snapshot write failed")

    monkeypatch.setattr(store, "save_snapshot", fail_save)
    response = await c.post(f"/api/recipients/{rid}/baseline/reset", headers=auth_header(OWNER))
    assert response.status_code == 500
    assert await sql(url, "select baseline_reset_at from care_recipients where id = :r", r=rid) == [(None,)]
    assert await sql(url, "select count(*) from baselines where recipient_id = :r", r=rid) == [(2,)]
    assert await sql(url, "select value from index_snapshots where recipient_id = :r", r=rid) == [(100,)]


async def test_reset_waits_for_parallel_result_before_setting_cutoff(env, monkeypatch) -> None:
    c, url = env
    rid, h = await device_for(c, OWNER)
    start = datetime(2026, 3, 8, 23, 59, tzinfo=BISHKEK)
    later = start + timedelta(minutes=2)
    await sql(
        url, "update care_recipients set created_at = :t where id = :r", r=rid, t=start - timedelta(days=1)
    )
    monkeypatch.setattr(device_sessions, "datetime", Mock(wraps=datetime, **{"now.return_value": start}))
    reset_clock = Mock(wraps=datetime, **{"now.return_value": start})
    monkeypatch.setattr(family_index, "datetime", reset_clock)
    refresh = device_sessions.refresh_index
    writing = asyncio.Event()
    release = asyncio.Event()

    async def wait_before_saving(*args) -> None:
        writing.set()
        await release.wait()
        await refresh(*args)

    monkeypatch.setattr(device_sessions, "refresh_index", wait_before_saving)
    async with asyncio.TaskGroup() as tasks:
        result = tasks.create_task(c.post("/api/device/games", headers=h, json=attempt("recall", at=start)))
        try:
            await asyncio.wait_for(writing.wait(), timeout=5)
            reset = tasks.create_task(
                c.post(f"/api/recipients/{rid}/baseline/reset", headers=auth_header(OWNER))
            )
            done, _ = await asyncio.wait({reset}, timeout=0.2)
            assert not done
            reset_clock.now.assert_not_called()
            reset_clock.now.return_value = later
        finally:
            release.set()
    assert result.result().status_code == 201
    assert reset.result().status_code == 204
    assert await sql(url, "select baseline_reset_at from care_recipients where id = :r", r=rid) == [(later,)]
    assert await sql(url, "select count(*) from baselines where recipient_id = :r", r=rid) == [(0,)]
    assert await sql(url, "select day from index_snapshots where recipient_id = :r order by day", r=rid) == [
        (start.date(),),
        (later.date(),),
    ]


async def test_rebuilds_frozen_norm_and_history_only_for_changes_in_window(
    env, rule_sessions, monkeypatch
) -> None:
    c, url = env
    rid, h = await device_for(c, OWNER)
    recipient_id = uuid.UUID(rid)
    first = datetime(2026, 2, 1, 12, tzinfo=BISHKEK)
    now = first + timedelta(days=29)
    await sql(
        url, "update care_recipients set created_at = :t where id = :r", r=rid, t=first - timedelta(days=1)
    )
    clock = Mock(wraps=datetime, **{"now.return_value": now})
    monkeypatch.setattr(device_sessions, "datetime", clock)
    monkeypatch.setattr(family_sessions, "datetime", clock)
    session_ids = {d: uuid.uuid4() for d in (4, 27)}
    earlier_day = first.date() + timedelta(days=8)
    async with rule_sessions.begin() as s:
        s.add_all(
            [
                ElderSession(
                    id=sid,
                    recipient_id=recipient_id,
                    kind="daily",
                    support_level="independent",
                    started_at=first + timedelta(days=d),
                )
                for d, sid in session_ids.items()
            ]
        )
        await s.flush()
        for d in range(30):
            moment = first + timedelta(days=d)
            s.add(
                GameResult(
                    recipient_id=recipient_id,
                    session_id=session_ids.get(d),
                    game="sequence",
                    counts_for_index=True,
                    metrics={"span": 9 if d in session_ids else 5, "mean_inter_tap_ms": 800},
                    started_at=moment,
                    finished_at=moment,
                    local_day=moment.date(),
                )
            )
        await store.recompute_day(s, recipient_id, earlier_day)
        await store.recompute_day(s, recipient_id, now.date())

    baseline_query = (
        "select mean, n, status, frozen_at from baselines where recipient_id = :r and metric_key = 'seq_span'"
    )
    old = await sql(url, baseline_query, r=rid)
    [(mean, n, status, frozen_at)] = old
    assert mean == pytest.approx(5 + 4 / 19)
    assert (n, status, frozen_at) == (19, "frozen", first.replace(hour=0) + timedelta(days=20))
    owner = auth_header(OWNER)
    outside = await c.patch(
        f"/api/sessions/{session_ids[27]}",
        headers=owner,
        json={"excluded_from_index": True, "excluded_reason": "manual"},
    )
    assert outside.status_code == 200 and await sql(url, baseline_query, r=rid) == old
    inside_url = f"/api/sessions/{session_ids[4]}"
    off = await c.patch(
        inside_url, headers=owner, json={"excluded_from_index": True, "excluded_reason": "manual"}
    )
    assert off.status_code == 200
    assert await sql(url, baseline_query, r=rid) == [(5, 18, "frozen", frozen_at)]
    prev_mean = (
        "select metrics_used->'seq_span'->'mean' from index_snapshots where recipient_id = :r and day = :d"
    )
    assert await sql(url, prev_mean, r=rid, d=earlier_day) == [(5,)]
    on = await c.patch(inside_url, headers=owner, json={"excluded_from_index": False})
    assert on.status_code == 200 and await sql(url, baseline_query, r=rid) == old
    assert await sql(url, prev_mean, r=rid, d=earlier_day) == [(5.5714,)]

    # Запоздавшая первая попытка дня внутри окна заменяет обычную, не сдвигая границу заморозки.
    late = await new_game(c, h, 8, at=first + timedelta(days=8, minutes=-1))
    assert late.status_code == 201 and late.json()["counts_for_index"] is True
    [(mean, n, status, at)] = await sql(url, baseline_query, r=rid)
    assert mean == pytest.approx(5 + 7 / 19)
    assert (n, status, at) == (19, "frozen", frozen_at)


async def test_clock_monthly_uses_local_days_and_latest_result_across_dst(env, rule_sessions) -> None:
    c, url = env
    rid, _ = await device_for(c, OWNER)
    await sql(url, "update care_recipients set timezone = 'America/New_York' where id = :r", r=rid)
    for total, stamp in [
        (10, "2026-02-01T04:59:00Z"),  # 31 января, 23:59 EST
        (8, "2026-03-09T03:59:00Z"),  # 8 марта, 23:59 EDT
        (6, "2026-03-09T04:00:00Z"),  # 9 марта, 00:00 EDT
        (7, "2026-03-09T05:00:00Z"),  # 9 марта, 01:00 EDT
    ]:
        await sql(url, CLOCK_SQL, r=rid, t=total, p='{"total_time_s": 90}', c=datetime.fromisoformat(stamp))
    async with rule_sessions.begin() as s:
        first = await store.recompute_day(s, uuid.UUID(rid), date(2026, 1, 31))
        before = await store.recompute_day(s, uuid.UUID(rid), date(2026, 3, 8))
        after = await store.recompute_day(s, uuid.UUID(rid), date(2026, 3, 9))
        assert first is not None and first.baselines["clock_total"].status == "provisional"
        assert before is not None and before.metrics_used["clock_total"]["value"] == 8
        assert after is not None and after.metrics_used["clock_total"]["value"] == 7
    assert await sql(
        url,
        "select mean, frozen_at from baselines where recipient_id = :r and metric_key = 'clock_total'",
        r=rid,
    ) == [(9, datetime(2026, 3, 8, 5, tzinfo=UTC))]  # В полночь 8 марта ещё EST (UTC−5).


async def low_snapshots(session: AsyncSession, rid: uuid.UUID, *, following_days: int = 0) -> None:
    await session.execute(
        insert(IndexSnapshot),
        [
            {
                "recipient_id": rid,
                "day": RULE_DAY + timedelta(days=i),
                "value": 85,
                "domains": {},
                "metrics_used": {},
                "baseline_ready": True,
            }
            for i in range(-20, following_days + 1)
        ],
    )


def clock_result(
    rid: uuid.UUID, total: int, moment: datetime, *, session_id: uuid.UUID | None = None
) -> ClockTest:
    return ClockTest(
        id=uuid.uuid4(),
        recipient_id=rid,
        session_id=session_id,
        raw={},
        total=total,
        contour=2,
        numbers=4,
        hands=max(total - 6, 0),
        findings=[],
        process={},
        detected={},
        model_version="test",
        created_at=moment,
    )


def orientation_result(
    rid: uuid.UUID, score: int, moment: datetime, *, session_id: uuid.UUID | None = None
) -> GameResult:
    return GameResult(
        id=uuid.uuid4(),
        recipient_id=rid,
        session_id=session_id,
        game="orientation",
        counts_for_index=True,
        metrics={"score": score},
        started_at=moment,
        finished_at=moment,
        local_day=moment.date(),
    )


async def test_run_rules_parallel_per_recipient_and_kind(env, rule_sessions) -> None:
    c, url = env
    rid = uuid.UUID((await device_for(c, OWNER, education_years=5))[0])
    other = uuid.UUID((await device_for(c, OWNER))[0])
    async with rule_sessions.begin() as s:
        await low_snapshots(s, rid, following_days=14)
        await low_snapshots(s, other)
        s.add(clock_result(rid, 6, RULE_TIME))

    attempting = asyncio.Event()

    async def parallel_run() -> list[str]:
        async with rule_sessions.begin() as s:
            attempting.set()
            return [alert.kind for alert in await run_rules(s, rid, RULE_DAY)]

    async with asyncio.TaskGroup() as tasks:
        async with rule_sessions.begin() as s:
            assert {a.kind for a in await run_rules(s, rid, RULE_DAY)} == {"decline", "clock_drop"}
            second = tasks.create_task(parallel_run())
            await attempting.wait()
            done, _ = await asyncio.wait({second}, timeout=0.2)
            assert not done  # запуск ждёт завершения первой транзакции
    assert second.result() == []

    async with rule_sessions.begin() as s:
        s.add(clock_result(rid, 6, RULE_TIME + timedelta(days=13)))
        assert await run_rules(s, rid, RULE_DAY + timedelta(days=13)) == []
        assert {a.kind for a in await run_rules(s, rid, RULE_DAY + timedelta(days=14))} == {
            "decline",
            "clock_drop",
        }
        assert [a.kind for a in await run_rules(s, other, RULE_DAY)] == ["decline"]
    assert await sql(url, "select count(*) from alerts where recipient_id = :r", r=rid) == [(4,)]


async def test_run_rules_monthly_alerts_require_a_new_result(env, rule_sessions) -> None:
    c, _ = env
    rid = uuid.UUID((await device_for(c, OWNER, education_years=5))[0])
    clock = clock_result(rid, 6, RULE_TIME)
    orientation = orientation_result(rid, 3, RULE_TIME)
    async with rule_sessions.begin() as s:
        s.add_all(
            [
                clock,
                orientation_result(rid, 5, RULE_TIME - timedelta(days=60)),
                orientation_result(rid, 5, RULE_TIME - timedelta(days=30)),
                orientation,
            ]
        )
        hits = await run_rules(s, rid, RULE_DAY)
        assert {a.payload["rule"]: a.payload["result_id"] for a in hits} == {
            "R3": str(clock.id),
            "R5": str(orientation.id),
        }
    async with rule_sessions.begin() as s:
        assert await run_rules(s, rid, RULE_DAY + timedelta(days=14)) == []
        moment = RULE_TIME + timedelta(days=30)
        s.add_all([clock_result(rid, 6, moment), orientation_result(rid, 3, moment)])
        assert {a.payload["rule"] for a in await run_rules(s, rid, moment.date())} == {"R3", "R5"}


@pytest.mark.parametrize("exclude", [True, False], ids=["excluded", "baseline-reset"])
async def test_run_rules_ignores_ineligible_checks_and_stale_snapshots(
    env, rule_sessions, exclude: bool
) -> None:
    c, _ = env
    rid = uuid.UUID((await device_for(c, OWNER, education_years=10))[0])
    moment = RULE_TIME - (timedelta(days=20) if exclude else timedelta(hours=2))
    async with rule_sessions.begin() as s:
        sid = uuid.uuid4()
        s.add(
            ElderSession(
                id=sid,
                recipient_id=rid,
                kind="screening",
                started_at=moment,
                support_level="independent",
            )
        )
        await s.flush()
        s.add_all(
            [
                clock_result(rid, 6, moment, session_id=sid),
                orientation_result(rid, 5, RULE_TIME - timedelta(days=60)),
                orientation_result(rid, 5, RULE_TIME - timedelta(days=30)),
                orientation_result(rid, 3, moment + timedelta(hours=1), session_id=sid),
            ]
        )
        await low_snapshots(s, rid)

    async with rule_sessions() as s:
        assert {a.payload["rule"] for a in await run_rules(s, rid, RULE_DAY)} == {"R3", "R5"}
        await s.rollback()

    async with rule_sessions.begin() as s:
        if exclude:
            # Прежний снимок в начале интервала мог понизить последующие снимки на несколько недель.
            await s.execute(
                text("update sessions set excluded_from_index = true where id = :id"), {"id": sid}
            )
        else:
            # Результаты и снимок того же местного дня тоже относятся к прежней норме.
            await s.execute(
                text("update care_recipients set baseline_reset_at = :t where id = :id"),
                {"t": RULE_TIME, "id": rid},
            )
        assert await run_rules(s, rid, RULE_DAY) == []
