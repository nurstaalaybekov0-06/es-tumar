"""Задача 3.1: сессии, результаты игр, тест часов с телефона, исключение сессии семьёй.

ТЗ 8.4–8.5, 8.22, 10.4, 10.6.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import httpx
import pytest

from app.api.public import get_recognizer
from app.main import create_app
from app.ratelimit import limiter
from app.services.clock.recognizer import LabelHintRecognizer
from app.services.clock.synthetic import make_clock
from tests.api.conftest import client_for
from tests.api.test_devices import code_for, new_recipient, pair
from tests.api.test_recipients import FakeStorage, sql
from tests.auth import auth_header, verifier
from tests.conftest import make_settings

OWNER = uuid.uuid4()
STRANGER = uuid.uuid4()
NOW = datetime.now(UTC)

GAMES = {
    "sequence": {"span": 5, "errors": 1, "mean_inter_tap_ms": 820.5, "duration_ms": 61000},
    "pairs": {"moves": 9, "efficiency": 0.667, "perseverative_errors": 1, "duration_ms": 72000},
    "trail": {"duration_ms": 41000, "errors": 0, "mean_inter_tap_ms": 2900.0, "layout_id": 3},
    "recall": {"hits": 2, "duration_ms": 9000},
    "orientation": {"score": 4, "wrong": ["season"], "answer_ms": [3000, 2500, 2000, 4000, 1500]},
}


@pytest.fixture
async def env(clean_db: str) -> AsyncIterator[tuple[httpx.AsyncClient, str]]:
    limiter.reset()
    app = create_app(make_settings(DATABASE_URL=clean_db))
    app.state.token_verifier = verifier()
    app.state.storage = FakeStorage()
    app.dependency_overrides[get_recognizer] = LabelHintRecognizer
    async with app.router.lifespan_context(app), client_for(app) as c:
        yield c, clean_db


async def device_for(
    c: httpx.AsyncClient, user: uuid.UUID = OWNER, **over: object
) -> tuple[str, dict[str, str]]:
    rid = await new_recipient(c, user, **over)
    token = (await pair(c, (await code_for(c, rid, user))["code"])).json()["device_token"]
    return rid, {"X-Device-Token": token}


async def start(c: httpx.AsyncClient, h: dict[str, str], **body: object) -> httpx.Response:
    return await c.post("/api/device/sessions", headers=h, json={"kind": "daily", **body})


async def test_daily_session_lifecycle(env) -> None:
    c, url = env
    _, h = await device_for(c)
    resp = await start(c, h, context={"feeling": "good", "slept_well": False})
    assert resp.status_code == 201
    sid = resp.json()["session_id"]
    assert resp.json()["excluded_from_index"] is False
    fin = await c.post(
        f"/api/device/sessions/{sid}/finish", headers=h, json={"steps": {"sequence": "done", "pairs": "done"}}
    )
    assert fin.status_code == 204
    row = await sql(
        url,
        "select support_level, context, steps, finished_at is not null from sessions where id = :s",
        s=sid,
    )
    assert row[0][0] == "independent"
    assert row[0][1] == {"feeling": "good", "slept_well": False}  # «плохо спал(а)» — только пометка
    assert row[0][2] == {"sequence": "done", "pairs": "done"} and row[0][3] is True


async def test_unwell_session_excluded(env) -> None:
    c, _ = env
    _, h = await device_for(c)
    body = (await start(c, h, kind="screening", context={"feeling": "bad"})).json()
    assert body["excluded_from_index"] is True and body["excluded_reason"] == "unwell"


async def test_support_modes(env) -> None:
    c, _ = env
    rid, h = await device_for(c, support_level="supported")
    blocked = await start(c, h, kind="screening")
    assert blocked.status_code == 409 and blocked.json()["code"] == "ASSISTANCE_REQUIRED"
    assert (await start(c, h, kind="screening", assisted=True)).status_code == 201
    assert (await start(c, h)).status_code == 201  # занятия — можно самому
    await c.patch(f"/api/recipients/{rid}", headers=auth_header(OWNER), json={"support_level": "supervised"})
    supervised = await start(c, h, assisted=True)
    assert supervised.status_code == 409 and supervised.json()["code"] == "SESSIONS_DISABLED"


async def test_acute_window_marks_new_sessions(env) -> None:
    c, url = env
    rid, h = await device_for(c)
    await sql(url, "update care_recipients set acute_window_until = current_date + 5 where id = :r", r=rid)
    body = (await start(c, h)).json()
    assert body["excluded_reason"] == "acute"


async def test_games_first_attempt_of_day_counts(env) -> None:
    c, url = env
    _, h = await device_for(c)
    sid = (await start(c, h)).json()["session_id"]
    for game, metrics in GAMES.items():
        body = {
            "game": game,
            "session_id": sid,
            "metrics": metrics,
            "started_at": (NOW - timedelta(minutes=2)).isoformat(),
            "finished_at": NOW.isoformat(),
        }
        first = await c.post("/api/device/games", headers=h, json=body)
        assert first.status_code == 201, (game, first.text)
        assert first.json()["counts_for_index"] is True
        second = await c.post("/api/device/games", headers=h, json=body)
        assert second.json()["counts_for_index"] is False, game
    rows = await sql(url, "select count(*) filter (where counts_for_index), count(*) from game_results")
    assert rows == [(5, 10)]


@pytest.mark.parametrize(
    ("game", "metrics"),
    [
        ("sequence", {"span": 12, "errors": 0, "mean_inter_tap_ms": 500, "duration_ms": 1000}),
        ("pairs", {"moves": 3, "efficiency": 2, "perseverative_errors": 0, "duration_ms": 1000}),
        ("recall", {"hits": 4, "duration_ms": 1000}),
        ("orientation", {"score": 5, "wrong": ["year"], "answer_ms": []}),
        ("trail", {"duration_ms": 1000}),
        ("recall", {"hits": 1, "duration_ms": 1000, "extra": 1}),
    ],
)
async def test_game_metrics_validation(env, game: str, metrics: dict) -> None:
    c, _ = env
    _, h = await device_for(c)
    body = {"game": game, "metrics": metrics, "started_at": NOW.isoformat(), "finished_at": NOW.isoformat()}
    assert (await c.post("/api/device/games", headers=h, json=body)).status_code == 422


async def test_device_cannot_use_foreign_session(env) -> None:
    c, _ = env
    _, h_a = await device_for(c)
    _, h_b = await device_for(c, user=STRANGER, display_name="Ата")
    sid_b = (await start(c, h_b)).json()["session_id"]
    assert (await c.post(f"/api/device/sessions/{sid_b}/finish", headers=h_a, json={})).status_code == 404
    body = {"game": "recall", "session_id": sid_b, "metrics": GAMES["recall"],
            "started_at": NOW.isoformat(), "finished_at": NOW.isoformat()}  # fmt: skip
    assert (await c.post("/api/device/games", headers=h_a, json=body)).status_code == 404


async def test_clock_test_saved_with_education_rules(env) -> None:
    c, url = env
    rid, h = await device_for(c, education_years=3)
    sid = (await start(c, h, kind="screening")).json()["session_id"]
    drawing = make_clock(missing=frozenset({4, 9})).model_dump(by_alias=True, mode="json")
    resp = await c.post("/api/device/clock-tests", headers=h, json={**drawing, "session_id": sid})
    assert resp.status_code == 201, resp.text
    assert resp.json()["total"] == 8 and resp.json()["level"] is None  # образование < 5 лет (ТЗ 8.1.8)
    stored = await sql(
        url,
        "select total, numbers, level, session_id from clock_tests where recipient_id = :r",
        r=rid,
    )
    assert stored == [(8, 2, None, uuid.UUID(sid))]


async def test_family_excludes_and_restores_session(env) -> None:
    c, _ = env
    _, h = await device_for(c)
    sid = (await start(c, h)).json()["session_id"]
    off = await c.patch(
        f"/api/sessions/{sid}",
        headers=auth_header(OWNER),
        json={"excluded_from_index": True, "excluded_reason": "manual"},
    )
    assert off.status_code == 200 and off.json()["excluded_reason"] == "manual"
    on = await c.patch(
        f"/api/sessions/{sid}", headers=auth_header(OWNER), json={"excluded_from_index": False}
    )
    assert on.json()["excluded_from_index"] is False and on.json()["excluded_reason"] is None
    assert (
        await c.patch(
            f"/api/sessions/{sid}", headers=auth_header(STRANGER), json={"excluded_from_index": True}
        )
    ).status_code == 404
    assert (
        await c.patch(
            f"/api/sessions/{uuid.uuid4()}", headers=auth_header(OWNER), json={"excluded_from_index": True}
        )
    ).status_code == 404


async def test_unwell_reason_kept_when_family_excludes_again(env) -> None:
    c, _ = env
    _, h = await device_for(c)
    sid = (await start(c, h, context={"feeling": "bad"})).json()["session_id"]
    resp = await c.patch(
        f"/api/sessions/{sid}", headers=auth_header(OWNER), json={"excluded_from_index": True}
    )
    assert resp.json()["excluded_reason"] == "unwell"
