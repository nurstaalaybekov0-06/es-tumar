"""Задача 3.1: сессии, результаты игр, тест часов с телефона, исключение сессии семьёй.

ТЗ 8.4–8.5, 8.22, 10.4, 10.6.
"""

from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import Mock

import httpx
import pytest

from app.api import device, device_sessions
from app.api.deps import DeviceContext, get_device
from app.api.public import get_recognizer
from app.db import get_session
from app.i18n.findings import Lang, level_text
from app.main import create_app
from app.middleware import MAX_JSON_BODY
from app.ratelimit import limiter
from app.services import sessions as session_service
from app.services.clock.recognizer import LabelHintRecognizer
from app.services.clock.synthetic import make_clock
from tests.api.conftest import client_for
from tests.api.test_devices import code_for, new_recipient, pair
from tests.api.test_recipients import FakeStorage, add_member, sql
from tests.auth import auth_header, verifier
from tests.conftest import make_settings

OWNER = uuid.uuid4()
STRANGER = uuid.uuid4()

GAMES = {
    "sequence": {"span": 5, "errors": 1, "mean_inter_tap_ms": 820.5, "duration_ms": 61000},
    "pairs": {"moves": 9, "efficiency": 0.667, "perseverative_errors": 1, "duration_ms": 72000},
    "trail": {"duration_ms": 41000, "errors": 0, "mean_inter_tap_ms": 2900.0, "layout_id": 3},
    "recall": {"hits": 2, "duration_ms": 9000},
    "orientation": {"score": 4, "wrong": ["season"], "answer_ms": [3000, 2500, 2000, 4000, 1500]},
}


SCREENING_STEPS = {
    "wellbeing": "done",
    "memorize": "done",
    "orientation": "done",
    "clock": "skipped",
    "recall": "done",
    "speech": "skipped",
    "mood": "skipped",
}


async def save_screening_games(c: httpx.AsyncClient, h: dict[str, str], sid: str) -> None:
    for game in ("orientation", "recall"):
        response = await c.post("/api/device/games", headers=h, json=attempt(game, session_id=sid))
        assert response.status_code == 201, response.text


@pytest.fixture
def recognizer() -> LabelHintRecognizer:
    return LabelHintRecognizer()


@pytest.fixture
async def env(
    clean_db: str, recognizer: LabelHintRecognizer | None
) -> AsyncIterator[tuple[httpx.AsyncClient, str]]:
    limiter.reset()
    app = create_app(make_settings(DATABASE_URL=clean_db))
    app.state.token_verifier = verifier()
    app.state.storage = FakeStorage()
    app.dependency_overrides[get_recognizer] = lambda: recognizer
    async with app.router.lifespan_context(app), client_for(app) as c:
        yield c, clean_db


@pytest.fixture
async def validation_client() -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(make_settings())
    app.dependency_overrides[get_device] = lambda: DeviceContext(uuid.uuid4(), uuid.uuid4())
    app.dependency_overrides[get_session] = lambda: None
    async with client_for(app) as c:
        yield c


async def device_for(
    c: httpx.AsyncClient, user: uuid.UUID = OWNER, **over: object
) -> tuple[str, dict[str, str]]:
    rid = await new_recipient(c, user, **over)
    token = (await pair(c, (await code_for(c, rid, user))["code"])).json()["device_token"]
    return rid, {"X-Device-Token": token}


async def start(c: httpx.AsyncClient, h: dict[str, str], **body: object) -> httpx.Response:
    return await c.post("/api/device/sessions", headers=h, json={"kind": "daily", **body})


def attempt(game: str, at: datetime | None = None, **body: object) -> dict[str, Any]:
    timestamp = (at or datetime.now(UTC)).isoformat()
    return {"game": game, "metrics": GAMES[game], "started_at": timestamp, "finished_at": timestamp, **body}


def drawing_for(session_id: str | None) -> dict[str, Any]:
    drawing = make_clock(missing=frozenset({4, 9})).model_dump(by_alias=True, mode="json")
    return {**drawing, "session_id": session_id}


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


async def test_finish_retry_keeps_first_steps_and_timestamp(env) -> None:
    c, url = env
    _, h = await device_for(c)
    sid = (await start(c, h)).json()["session_id"]
    path = f"/api/device/sessions/{sid}/finish"
    assert (await c.post(path, headers=h, json={"steps": {"sequence": "done"}})).status_code == 204
    query = "select steps, finished_at from sessions where id = :s"
    first = await sql(url, query, s=sid)
    assert first[0][0] == {"sequence": "done"} and first[0][1] is not None
    assert (await c.post(path, headers=h, json={"steps": {"sequence": "skipped"}})).status_code == 204
    assert await sql(url, query, s=sid) == first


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
    daily = await start(c, h)
    assert daily.status_code == 201  # занятия — можно самому
    sid = daily.json()["session_id"]
    game = await c.post("/api/device/games", headers=h, json=attempt("sequence", session_id=sid))
    assert game.status_code == 201
    for session_id in (None, sid):
        clock = await c.post("/api/device/clock-tests", headers=h, json=drawing_for(session_id))
        assert clock.status_code == 409 and clock.json()["code"] == "ASSISTANCE_REQUIRED"
        recall = await c.post("/api/device/games", headers=h, json=attempt("recall", session_id=session_id))
        assert recall.status_code == 409 and recall.json()["code"] == "ASSISTANCE_REQUIRED"
    await c.patch(f"/api/recipients/{rid}", headers=auth_header(OWNER), json={"support_level": "supervised"})
    supervised = await start(c, h, assisted=True)
    assert supervised.status_code == 409 and supervised.json()["code"] == "SESSIONS_DISABLED"
    for session_id in (None, sid):
        game = await c.post("/api/device/games", headers=h, json=attempt("sequence", session_id=session_id))
        assert game.status_code == 409 and game.json()["code"] == "SESSIONS_DISABLED"
        clock = await c.post("/api/device/clock-tests", headers=h, json=drawing_for(session_id))
        assert clock.status_code == 409 and clock.json()["code"] == "SESSIONS_DISABLED"


@pytest.mark.parametrize("feeling", [None, "bad"])
async def test_acute_window_marks_new_sessions(env, feeling: str | None) -> None:
    c, url = env
    rid, h = await device_for(c)
    await sql(url, "update care_recipients set acute_window_until = current_date + 5 where id = :r", r=rid)
    body = (await start(c, h, context={"feeling": feeling})).json()
    assert body["excluded_reason"] == "acute"
    assert body["excluded_from_index"] is True
    context = {"feeling": "bad", "unwell": True} if feeling == "bad" else {}
    assert await sql(url, "select context from sessions where id = :s", s=body["session_id"]) == [(context,)]


async def test_games_first_attempt_of_day_counts(env) -> None:
    c, url = env
    _, h = await device_for(c)
    sid = (await start(c, h)).json()["session_id"]
    for game in GAMES:
        body = attempt(game, session_id=sid)
        first = await c.post("/api/device/games", headers=h, json=body)
        assert first.status_code == 201, (game, first.text)
        assert first.json()["counts_for_index"] is True
        second = await c.post("/api/device/games", headers=h, json=body)
        assert second.status_code == 201, second.text
        assert second.json()["counts_for_index"] is False, game
    rows = await sql(url, "select count(*) filter (where counts_for_index), count(*) from game_results")
    assert rows == [(5, 10)]
    assert await sql(url, "select metrics->'efficiency' from game_results where game = 'pairs'") == [
        (6 / 9,),
        (6 / 9,),
    ]


async def test_device_me_practice_and_screening_counters(env) -> None:
    """Метка «сегодня» у «Занятий» и номер проверки для наборов картинок (ТЗ 5.2, 8.2, 8.5)."""
    c, url = env
    _, h = await device_for(c)

    async def me() -> dict[str, Any]:
        return (await c.get("/api/device/me", headers=h)).json()

    async def save(game: str, session_id: str) -> None:
        resp = await c.post("/api/device/games", headers=h, json=attempt(game, session_id=session_id))
        assert resp.status_code == 201, resp.text

    assert (await me())["practiced_today"] is False and (await me())["screenings_done"] == 0
    screening = (await start(c, h, kind="screening")).json()["session_id"]
    for game in ("recall", "orientation"):  # результаты проверки — не «занятие»
        await save(game, screening)
    assert (await me())["practiced_today"] is False
    assert (await me())["screenings_done"] == 0  # незавершённая проверка не считается
    assert (
        await c.post(f"/api/device/sessions/{screening}/finish", headers=h, json={"steps": SCREENING_STEPS})
    ).status_code == 204
    after_check = await me()
    assert after_check["screenings_done"] == 1 and after_check["test_due"] is False

    daily = (await start(c, h)).json()["session_id"]
    await save("sequence", daily)
    assert (await me())["practiced_today"] is True
    await sql(url, "update game_results set local_day = local_day - 1 where game = 'sequence'")  # вчера
    assert (await me())["practiced_today"] is False
    await save("trail", daily)
    assert (await me())["practiced_today"] is True


async def test_practiced_today_changes_at_recipient_midnight(env, monkeypatch) -> None:
    c, url = env
    rid, h = await device_for(c)
    await sql(
        url,
        "update care_recipients set timezone = 'Asia/Bishkek', created_at = '2026-01-01T00:00:00Z' "
        "where id = :r",
        r=rid,
    )
    before = datetime(2026, 7, 4, 17, 59, 59, tzinfo=UTC)
    midnight = before + timedelta(seconds=1)
    clock = Mock(wraps=datetime, **{"now.return_value": before})
    monkeypatch.setattr(device, "datetime", clock)
    monkeypatch.setattr(device_sessions, "datetime", clock)
    yesterday = await c.post("/api/device/games", headers=h, json=attempt("sequence", before))
    assert yesterday.status_code == 201, yesterday.text
    assert yesterday.json()["local_day"] == "2026-07-04"
    assert (await c.get("/api/device/me", headers=h)).json()["practiced_today"] is True
    clock.now.return_value = midnight
    assert (await c.get("/api/device/me", headers=h)).json()["practiced_today"] is False
    today = await c.post("/api/device/games", headers=h, json=attempt("trail", midnight))
    assert today.status_code == 201, today.text
    assert today.json()["local_day"] == "2026-07-05"
    assert (await c.get("/api/device/me", headers=h)).json()["practiced_today"] is True


async def test_incomplete_screening_keeps_request_until_results_saved(env) -> None:
    c, url = env
    rid, h = await device_for(c)
    await sql(url, "update care_recipients set test_requested_at = now() where id = :r", r=rid)
    sid = (await start(c, h, kind="screening")).json()["session_id"]
    path = f"/api/device/sessions/{sid}/finish"
    for report in ({}, SCREENING_STEPS):
        rejected = await c.post(path, headers=h, json={"steps": report})
        assert rejected.status_code == 409 and rejected.json()["code"] == "SCREENING_INCOMPLETE"
        assert await sql(url, "select finished_at from sessions where id = :s", s=sid) == [(None,)]
        assert await sql(
            url, "select test_requested_at is not null from care_recipients where id = :r", r=rid
        ) == [(True,)]
        assert (await c.get("/api/device/me", headers=h)).json()["test_due"] is True
    await save_screening_games(c, h, sid)
    missing_clock = {**SCREENING_STEPS, "clock": "done"}
    assert (await c.post(path, headers=h, json={"steps": missing_clock})).status_code == 409
    assert (await c.post(path, headers=h, json={"steps": SCREENING_STEPS})).status_code == 204
    assert (await c.get("/api/device/me", headers=h)).json()["test_due"] is False


async def test_repeated_screening_uploads_keep_single_result(env) -> None:
    c, url = env
    _, h = await device_for(c)
    sid = (await start(c, h, kind="screening")).json()["session_id"]
    at = datetime.now(UTC)
    body = attempt("recall", at, session_id=sid, client_ts=at.isoformat())
    for route, payload in (("games", body), ("clock-tests", drawing_for(sid))):
        responses = await asyncio.gather(
            *(c.post(f"/api/device/{route}", headers=h, json=payload) for _ in range(2))
        )
        assert [r.status_code for r in responses] == [201, 201], [r.text for r in responses]
        assert responses[0].json() == responses[1].json()
    assert await sql(
        url, "select (select count(*) from game_results), (select count(*) from clock_tests)"
    ) == [(1, 1)]


async def test_parallel_attempts_count_earliest_once(env) -> None:
    c, url = env
    _, h = await device_for(c)
    sid = (await start(c, h)).json()["session_id"]
    earlier = datetime.now(UTC)
    later = earlier + timedelta(microseconds=1)
    responses = await asyncio.gather(
        c.post("/api/device/games", headers=h, json=attempt("sequence", later, session_id=sid)),
        c.post("/api/device/games", headers=h, json=attempt("sequence", earlier, session_id=sid)),
        c.post("/api/device/games", headers=h, json=attempt("sequence", later, session_id=sid)),
    )
    assert all(r.status_code == 201 for r in responses), [r.text for r in responses]
    rows = await sql(url, "select started_at, counts_for_index from game_results order by started_at")
    assert rows == [(earlier, True), (later, False), (later, False)]


async def test_offline_attempts_use_start_day_and_keep_original_timestamp(env, monkeypatch) -> None:
    c, url = env
    rid, h = await device_for(c)
    await sql(
        url,
        "update care_recipients set timezone = 'America/New_York', created_at = '2026-01-01T00:00:00Z' "
        "where id = :r",
        r=rid,
    )
    now = datetime(2026, 3, 9, 12, tzinfo=UTC)
    monkeypatch.setattr(device_sessions, "datetime", Mock(wraps=datetime, **{"now.return_value": now}))
    before_midnight = datetime(2026, 3, 9, 3, 59, tzinfo=UTC)  # 8 марта, 23:59 EDT
    after_midnight = before_midnight + timedelta(minutes=1)
    late = attempt(
        "recall",
        before_midnight,
        finished_at=after_midnight.isoformat(),
        client_ts=after_midnight.isoformat(),
    )
    for body, day in [(late, "2026-03-08"), (attempt("recall", after_midnight), "2026-03-09")]:
        response = await c.post("/api/device/games", headers=h, json=body)
        assert response.status_code == 201, response.text
        assert response.json()["local_day"] == day and response.json()["counts_for_index"] is True
    earliest = attempt("recall", before_midnight - timedelta(hours=1))
    response = await c.post("/api/device/games", headers=h, json=earliest)
    assert response.status_code == 201 and response.json()["counts_for_index"] is True
    rows = await sql(
        url, "select counts_for_index, metrics->>'client_ts' from game_results order by started_at"
    )
    assert rows == [(True, None), (False, after_midnight.isoformat()), (True, None)]


async def test_failed_recompute_rolls_back_new_attempt_and_first_flag(env, monkeypatch) -> None:
    c, url = env
    _, h = await device_for(c)
    earlier = datetime.now(UTC)
    later = earlier + timedelta(microseconds=1)
    first = await c.post("/api/device/games", headers=h, json=attempt("sequence", later))
    assert first.status_code == 201

    async def fail_recompute(*args: object) -> None:
        raise RuntimeError("recompute failed")

    monkeypatch.setattr(session_service, "recompute_day", fail_recompute)
    response = await c.post("/api/device/games", headers=h, json=attempt("sequence", earlier))
    assert response.status_code == 500
    rows = await sql(url, "select id, counts_for_index from game_results")
    assert rows == [(uuid.UUID(first.json()["id"]), True)]


@pytest.mark.parametrize(
    ("game", "metrics"),
    [
        ("sequence", {"span": 12, "errors": 0, "mean_inter_tap_ms": 500, "duration_ms": 1000}),
        ("sequence", {**GAMES["sequence"], "span": True}),
        ("sequence", {**GAMES["sequence"], "mean_inter_tap_ms": "820.5"}),
        ("sequence", {**GAMES["sequence"], "mean_inter_tap_ms": float("nan")}),
        ("pairs", {"moves": 3, "efficiency": 2, "perseverative_errors": 0, "duration_ms": 1000}),
        ("pairs", {**GAMES["pairs"], "perseverative_errors": 4}),
        ("pairs", {**GAMES["pairs"], "efficiency": float("inf")}),
        ("trail", {**GAMES["trail"], "mean_inter_tap_ms": float("-inf")}),
        ("trail", {**GAMES["trail"], "layout_id": 1.0}),
        ("recall", {"hits": 4, "duration_ms": 1000}),
        ("orientation", {"score": 5, "wrong": ["year"], "answer_ms": []}),
        ("orientation", {**GAMES["orientation"], "answer_ms": [1] * 10_000}),
        ("orientation", {**GAMES["orientation"], "score": 3, "wrong": ["year", "year"]}),
        ("orientation", {**GAMES["orientation"], "score": 5}),
        ("trail", {"duration_ms": 1000}),
        ("recall", {"hits": 1, "duration_ms": 1000, "extra": 1}),
    ],
)
async def test_game_metrics_validation(
    validation_client: httpx.AsyncClient, game: str, metrics: dict
) -> None:
    body = attempt(game, metrics=metrics)
    response = await validation_client.post(
        "/api/device/games", content=json.dumps(body), headers={"Content-Type": "application/json"}
    )
    assert response.status_code == 422 and response.json()["code"] == "VALIDATION_ERROR"


@pytest.mark.parametrize(
    "timestamps",
    [
        {"started_at": "2026-01-01T12:00:00"},
        {"started_at": 1770000000},
        {"finished_at": "1770000000"},
        {"client_ts": "2026-01-01T12:00:00"},
        {"started_at": "2026-01-01T14:00:00+02:00", "finished_at": "2026-01-01T11:59:59Z"},
    ],
)
async def test_game_rejects_invalid_timestamp_format(
    validation_client: httpx.AsyncClient, timestamps: dict[str, object]
) -> None:
    response = await validation_client.post("/api/device/games", json=attempt("recall", **timestamps))
    assert response.status_code == 422 and response.json()["code"] == "VALIDATION_ERROR"


async def test_device_rejects_future_and_pre_registration_timestamps(env) -> None:
    c, url = env
    _, h = await device_for(c)
    future = datetime.now(UTC) + timedelta(days=1)
    old = datetime(2000, 1, 1, tzinfo=UTC)
    for moment in (future, old):
        resp = await start(c, h, client_ts=moment.isoformat())
        assert resp.status_code == 422 and resp.json()["code"] == "VALIDATION_ERROR"
        for body in (attempt("recall", moment), attempt("recall", client_ts=moment.isoformat())):
            resp = await c.post("/api/device/games", headers=h, json=body)
            assert resp.status_code == 422 and resp.json()["code"] == "VALIDATION_ERROR"
    assert await sql(url, "select (select count(*) from sessions), (select count(*) from game_results)") == [
        (0, 0)
    ]


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("POST", "/api/device/games"),
        ("POST", "/api/device/sessions"),
        ("POST", f"/api/device/sessions/{uuid.uuid4()}/finish"),
        ("POST", "/api/device/clock-tests"),
        ("PATCH", f"/api/sessions/{uuid.uuid4()}"),
    ],
)
async def test_result_routes_limit_fixed_and_streamed_request_bodies(
    validation_client: httpx.AsyncClient, method: str, path: str
) -> None:
    async def oversized_stream() -> AsyncIterator[bytes]:
        yield b" " * MAX_JSON_BODY
        yield b" "

    for content in (b" " * (MAX_JSON_BODY + 1), oversized_stream()):
        resp = await validation_client.request(
            method, path, content=content, headers={"Content-Type": "application/json"}
        )
        assert resp.status_code == 413 and resp.json()["code"] == "PAYLOAD_TOO_LARGE"


async def test_device_rejects_null_characters_in_persisted_json(validation_client: httpx.AsyncClient) -> None:
    clock = drawing_for(None)
    clock["device"] = {"pointer_type": "touch\x00"}
    assert (await validation_client.post("/api/device/clock-tests", json=clock)).status_code == 422
    finish = await validation_client.post(
        f"/api/device/sessions/{uuid.uuid4()}/finish", json={"steps": {"sequence\x00": "done"}}
    )
    assert finish.status_code == 422


async def test_device_cannot_use_foreign_session(env) -> None:
    c, url = env
    _, h_a = await device_for(c)
    _, h_b = await device_for(c, user=STRANGER, display_name="Ата")
    sid_b = (await start(c, h_b)).json()["session_id"]
    assert (await c.post(f"/api/device/sessions/{sid_b}/finish", headers=h_a, json={})).status_code == 404
    body = attempt("recall", session_id=sid_b)
    assert (await c.post("/api/device/games", headers=h_a, json=body)).status_code == 404
    response = await c.post("/api/device/clock-tests", headers=h_a, json=drawing_for(sid_b))
    assert response.status_code == 404 and response.json()["code"] == "NOT_FOUND"
    assert await sql(
        url, "select (select count(*) from game_results), (select count(*) from clock_tests)"
    ) == [(0, 0)]


async def test_device_cannot_add_results_to_finished_session(env) -> None:
    c, url = env
    _, h = await device_for(c)
    sid = (await start(c, h, kind="screening")).json()["session_id"]
    await save_screening_games(c, h, sid)
    assert (
        await c.post(f"/api/device/sessions/{sid}/finish", headers=h, json={"steps": SCREENING_STEPS})
    ).status_code == 204
    for path, body in (("games", attempt("recall", session_id=sid)), ("clock-tests", drawing_for(sid))):
        response = await c.post(f"/api/device/{path}", headers=h, json=body)
        assert response.status_code == 409 and response.json()["code"] == "SESSION_FINISHED"
    assert await sql(
        url, "select (select count(*) from game_results), (select count(*) from clock_tests)"
    ) == [(2, 0)]


@pytest.mark.parametrize(("locale", "education", "reads_writes"), [("ky", 3, True), ("ru", 10, False)])
async def test_clock_test_saved_with_education_rules(
    env, locale: Lang, education: int, reads_writes: bool
) -> None:
    c, url = env
    rid, h = await device_for(
        c, locale=locale, education_years=education, reads_writes=reads_writes, support_level="supported"
    )
    sid = (await start(c, h, kind="screening", assisted=True)).json()["session_id"]
    resp = await c.post("/api/device/clock-tests", headers=h, json=drawing_for(sid))
    assert resp.status_code == 201, resp.text
    assert resp.json()["total"] == 8 and resp.json()["level"] is None  # ТЗ 8.1.8
    assert resp.json()["level_text"] == level_text("education_low", locale)
    missing = "4 жана 9 сандары жетишпейт" if locale == "ky" else "Не хватает цифр 4 и 9"
    assert any(f["text"] == missing for f in resp.json()["findings"])
    stored = await sql(
        url,
        "select total, numbers, level, session_id from clock_tests where recipient_id = :r",
        r=rid,
    )
    assert stored == [(8, 2, None, uuid.UUID(sid))]


@pytest.mark.parametrize("recognizer", [None])
async def test_clock_without_recognizer_checks_ownership_before_503(env) -> None:
    c, url = env
    _, h = await device_for(c)
    _, other_h = await device_for(c, user=STRANGER)
    sid = (await start(c, h, kind="screening")).json()["session_id"]
    body = drawing_for(sid)
    foreign = await c.post("/api/device/clock-tests", headers=other_h, json=body)
    assert foreign.status_code == 404 and foreign.json()["code"] == "NOT_FOUND"
    own = await c.post("/api/device/clock-tests", headers=h, json=body)
    assert own.status_code == 503 and own.json()["code"] == "RECOGNIZER_UNAVAILABLE"
    assert await sql(url, "select count(*) from clock_tests") == [(0,)]


async def test_family_excludes_and_restores_session(env) -> None:
    c, url = env
    rid, h = await device_for(c)
    member = uuid.uuid4()
    await add_member(url, rid, member)
    sid = (await start(c, h)).json()["session_id"]
    result = await c.post("/api/device/games", headers=h, json=attempt("recall", session_id=sid))
    assert result.status_code == 201
    baseline_query = "select status from baselines where recipient_id = :r and metric_key = 'recall_hits'"
    assert await sql(url, baseline_query, r=rid) == [("provisional",)]
    off = await c.patch(
        f"/api/sessions/{sid}",
        headers=auth_header(member),
        json={"excluded_from_index": True, "excluded_reason": "manual"},
    )
    assert off.status_code == 200 and off.json()["excluded_reason"] == "manual"
    assert await sql(url, baseline_query, r=rid) == []
    on = await c.patch(
        f"/api/sessions/{sid}", headers=auth_header(member), json={"excluded_from_index": False}
    )
    assert on.status_code == 200
    assert on.json()["excluded_from_index"] is False and on.json()["excluded_reason"] is None
    assert await sql(url, baseline_query, r=rid) == [("provisional",)]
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


@pytest.mark.parametrize("reason", ["unwell", "acute"])
async def test_automatic_reason_kept_when_family_excludes_again(env, reason: str) -> None:
    c, url = env
    rid, h = await device_for(c)
    if reason == "acute":
        await sql(
            url, "update care_recipients set acute_window_until = current_date + 5 where id = :r", r=rid
        )
    sid = (await start(c, h, context={"feeling": "bad"})).json()["session_id"]
    resp = await c.patch(
        f"/api/sessions/{sid}",
        headers=auth_header(OWNER),
        json={"excluded_from_index": True, "excluded_reason": "manual"},
    )
    assert resp.status_code == 200 and resp.json()["excluded_reason"] == reason
    restore = await c.patch(
        f"/api/sessions/{sid}", headers=auth_header(OWNER), json={"excluded_from_index": False}
    )
    assert restore.status_code == 200 and restore.json()["excluded_reason"] is None
    assert restore.json()["excluded_from_index"] is False


async def test_outbox_game_retry_after_finish_preserves_single_attempt(env) -> None:
    c, url = env
    _, h = await device_for(c)
    sid = (await start(c, h)).json()["session_id"]
    at = datetime.now(UTC)
    body = attempt("sequence", at, session_id=sid, client_ts=at.isoformat())
    responses = await asyncio.gather(*(c.post("/api/device/games", headers=h, json=body) for _ in range(2)))
    assert [response.status_code for response in responses] == [201, 201]
    first, second = (response.json() for response in responses)
    assert first == second
    assert (
        await c.post(f"/api/device/sessions/{sid}/finish", headers=h, json={"steps": {"sequence": "done"}})
    ).status_code == 204
    repeated = await c.post("/api/device/games", headers=h, json=body)
    assert repeated.status_code == 201 and repeated.json() == first
    new_attempt = await c.post(
        "/api/device/games",
        headers=h,
        json=attempt("sequence", at - timedelta(milliseconds=1), session_id=sid, client_ts=at.isoformat()),
    )
    assert new_attempt.status_code == 409 and new_attempt.json()["code"] == "SESSION_FINISHED"
    assert await sql(url, "select id from game_results") == [(uuid.UUID(first["id"]),)]
