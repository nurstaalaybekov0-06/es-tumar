"""Задача 1.7: POST /api/public/clock/score (ТЗ 7.1, 8.1.3, 8.1.7, 10.1, 12)."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from threading import get_ident
from time import time
from typing import Any

import httpx
import pytest
from sqlalchemy import event
from starlette.types import Message, Scope
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

from app import ratelimit
from app.api import public
from app.api.public import get_recognizer
from app.db import get_session
from app.main import create_app
from app.middleware import MAX_JSON_BODY
from app.schemas.clock import ClockScoreResponse
from app.services.clock.recognizer import LabelHintRecognizer
from app.services.clock.synthetic import make_clock
from tests.api.conftest import client_for, count_rows
from tests.conftest import UNREACHABLE_DATABASE_URL, make_settings

URL = "/api/public/clock/score"
ORIGIN = "https://es.example.app"


def payload(**kw) -> dict:
    return make_clock(**kw).model_dump(by_alias=True, mode="json")


@pytest.fixture
async def client() -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(make_settings())
    app.dependency_overrides[get_recognizer] = LabelHintRecognizer
    async with app.router.lifespan_context(app), client_for(app) as c:
        yield c


async def test_scores_perfect_clock(client: httpx.AsyncClient) -> None:
    resp = await client.post(URL, json=payload())
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["total"] == 10 and body["max"] == 10
    assert {"contour", "numbers", "hands", "level", "level_text", "findings", "process", "detected"} <= set(
        body
    )
    assert body["level"] == "ok"
    assert body["education_note"] == "Результат зависит от образования"


async def test_lang_and_education_params(client: httpx.AsyncClient) -> None:
    resp = await client.post(
        URL, params={"lang": "ky", "education_years": 3}, json=payload(missing=frozenset({4, 9}))
    )
    body = resp.json()
    assert resp.status_code == 200
    assert body["level"] is None  # образование < 5 лет — уровень не показывается (ТЗ 8.1.8)
    assert body["total"] == 8
    assert any(f["text"] == "4 жана 9 сандары жетишпейт" for f in body["findings"])


@pytest.mark.parametrize("params", [{"lang": "en"}, {"education_years": -1}, {"education_years": 31}])
async def test_bad_query_params(client: httpx.AsyncClient, params: dict) -> None:
    resp = await client.post(URL, params=params, json=payload())
    assert resp.status_code == 422
    assert resp.json()["code"] == "VALIDATION_ERROR"


async def test_too_many_strokes_is_422(client: httpx.AsyncClient) -> None:
    body = payload()
    body["strokes"] = [
        {"phase": "numbers", "undone": False, "points": [[1, 1, 1, 0.5], [2, 2, 2, 0.5]]}
    ] * 401
    resp = await client.post(URL, json=body)
    assert resp.status_code == 422


async def test_too_many_points_is_422(client: httpx.AsyncClient) -> None:
    body = payload()
    body["strokes"] = [
        {"phase": "numbers", "undone": False, "points": [[1, 1, i, 0.5] for i in range(20_001)]}
    ]
    resp = await client.post(URL, json=body)
    assert resp.status_code == 422


async def test_body_over_1mb_is_413(client: httpx.AsyncClient) -> None:
    body = payload()
    body["strokes"] = [
        {
            "phase": "numbers",
            "undone": False,
            "points": [[123.456789, 234.567891, i, 0.5] for i in range(30_000)],
        }
    ]
    raw = json.dumps(body).encode()
    assert len(raw) > MAX_JSON_BODY
    resp = await client.post(URL, content=raw, headers={"content-type": "application/json", "Origin": ORIGIN})
    assert resp.status_code == 413
    assert resp.json() == {"detail": "Request body too large", "code": "PAYLOAD_TOO_LARGE"}
    assert resp.headers["access-control-allow-origin"] == ORIGIN


async def test_chunked_body_over_1mb_is_413(client: httpx.AsyncClient) -> None:
    chunk = b" " * 65_536

    async def stream():
        yield b'{"canvas":'
        for _ in range(20):  # ~1.3 МБ без Content-Length
            yield chunk

    resp = await client.post(
        URL, content=stream(), headers={"content-type": "application/json", "Origin": ORIGIN}
    )
    assert "content-length" not in resp.request.headers
    assert resp.status_code == 413
    assert resp.json() == {"detail": "Request body too large", "code": "PAYLOAD_TOO_LARGE"}
    assert resp.headers["access-control-allow-origin"] == ORIGIN


async def test_chunked_body_at_1mb_is_accepted(client: httpx.AsyncClient) -> None:
    raw = json.dumps(payload()).encode()

    async def stream() -> AsyncIterator[bytes]:
        yield raw
        yield b" " * (MAX_JSON_BODY - len(raw))

    resp = await client.post(URL, content=stream(), headers={"content-type": "application/json"})
    assert resp.status_code == 200
    assert resp.json()["total"] == 10


async def test_disconnect_during_body(caplog: pytest.LogCaptureFixture) -> None:
    app = create_app(make_settings())
    scope: Scope = {
        "type": "http",
        "method": "POST",
        "path": URL,
        "scheme": "http",
        "query_string": b"",
        "headers": [(b"content-type", b"application/json")],
        "client": ("198.51.100.10", 12345),
    }
    messages = iter([{"type": "http.request", "body": b'{"canvas":', "more_body": True}])
    sent: list[Message] = []

    async def receive() -> Message:
        return next(messages, {"type": "http.disconnect"})

    async def send(message: Message) -> None:
        sent.append(message)

    await app(scope, receive, send)
    assert [m["status"] for m in sent if m["type"] == "http.response.start"] == [400]
    assert "INTERNAL_SERVER_ERROR" not in caplog.text


async def test_rate_limit_30_per_hour(client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch) -> None:
    small = payload(hands=())
    for _ in range(30):
        assert (await client.post(URL, json=small)).status_code == 200
    monkeypatch.setattr(ratelimit, "time", lambda: time() + 1800)
    resp = await client.post(URL, json=small, headers={"Origin": ORIGIN})
    assert resp.status_code == 429
    assert resp.json()["code"] == "RATE_LIMITED"
    assert 1700 < int(resp.headers["retry-after"]) <= 1800
    assert resp.headers["access-control-allow-origin"] == ORIGIN
    assert "Retry-After" in resp.headers["access-control-expose-headers"]


async def test_invalid_requests_count_toward_quota(client: httpx.AsyncClient) -> None:
    async def unread_body() -> AsyncIterator[bytes]:
        pytest.fail("Тело запроса прочитано после отказа по заголовку или по квоте")
        yield b""

    headers = {"content-type": "application/json"}
    resp = await client.post(
        URL, content=unread_body(), headers={**headers, "Content-Length": str(MAX_JSON_BODY + 1)}
    )
    assert resp.status_code == 413
    assert (await client.post(URL, content=b"{", headers=headers)).status_code == 422
    assert (await client.post(URL, params={"lang": "en"}, json=payload())).status_code == 422
    for _ in range(27):
        assert (await client.post(URL, json={})).status_code == 422
    assert (await client.post(URL, content=unread_body(), headers=headers)).status_code == 429


@pytest.mark.parametrize("trusted_proxy", [True, False])
async def test_rate_limit_uses_client_ip_from_trusted_proxy_only(
    trusted_proxy: bool, caplog: pytest.LogCaptureFixture
) -> None:
    peer = "192.0.2.10"
    edge = "192.0.2.11"
    first_client = "198.51.100.10"
    second_client = "198.51.100.11"
    hosts = f"{peer},{edge}" if trusted_proxy else edge
    asgi_app = ProxyHeadersMiddleware(create_app(make_settings()), trusted_hosts=hosts)
    transport = httpx.ASGITransport(app=asgi_app, client=(peer, 12345))
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        for _ in range(30):
            resp = await c.post(URL, json={}, headers={"X-Forwarded-For": f"{first_client}, {edge}"})
            assert resp.status_code == 422
        forwards = f"203.0.113.20, {first_client}, {edge}"
        assert (await c.post(URL, json={}, headers={"X-Forwarded-For": forwards})).status_code == 429
        resp = await c.post(URL, json={}, headers={"X-Forwarded-For": f"{second_client}, {edge}"})
        assert resp.status_code == (422 if trusted_proxy else 429)
    assert peer not in caplog.text
    assert first_client not in caplog.text


async def test_works_without_database() -> None:
    def fail_on_db(*_: object) -> None:
        pytest.fail("Гостевая оценка обратилась к БД")

    app = create_app(make_settings(DATABASE_URL=UNREACHABLE_DATABASE_URL))
    app.dependency_overrides[get_recognizer] = LabelHintRecognizer
    app.dependency_overrides[get_session] = lambda: fail_on_db()
    async with app.router.lifespan_context(app), client_for(app) as c:
        event.listen(app.state.engine.sync_engine, "do_connect", fail_on_db)
        resp = await c.post(URL, json=payload())
    assert resp.status_code == 200


async def test_does_not_write_to_database(clean_db: str) -> None:
    app = create_app(make_settings(DATABASE_URL=clean_db))
    app.dependency_overrides[get_recognizer] = LabelHintRecognizer
    before = await count_rows(clean_db)
    async with app.router.lifespan_context(app), client_for(app) as c:
        assert (await c.post(URL, json=payload())).status_code == 200
    assert await count_rows(clean_db) == before


async def test_503_without_digit_model() -> None:
    app = create_app(make_settings())
    app.state.recognizer = None
    async with app.router.lifespan_context(app), client_for(app) as c:
        resp = await c.post(URL, json=payload())
    assert resp.status_code == 503
    assert resp.json()["code"] == "RECOGNIZER_UNAVAILABLE"


async def test_503_when_model_loading_fails(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    def fail_loading() -> None:
        raise RuntimeError("private-model-path")

    monkeypatch.setattr("app.main.load_recognizer", fail_loading)
    app = create_app(make_settings())
    async with app.router.lifespan_context(app), client_for(app) as c:
        resp = await c.post(URL, json=payload())
    assert resp.status_code == 503
    assert resp.json()["code"] == "RECOGNIZER_UNAVAILABLE"
    assert "RECOGNIZER_UNAVAILABLE" in caplog.text
    assert "private-model-path" not in caplog.text


async def test_scoring_runs_in_worker_thread(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    request_thread = get_ident()
    score_clock = public.score_clock

    def score_off_loop(*args: Any) -> ClockScoreResponse:
        assert get_ident() != request_thread
        return score_clock(*args)

    monkeypatch.setattr(public, "score_clock", score_off_loop)
    assert (await client.post(URL, json=payload())).status_code == 200


async def test_openapi_describes_clock_score(client: httpx.AsyncClient) -> None:
    spec = (await client.get("/openapi.json")).json()
    op = spec["paths"][URL]["post"]
    assert op["requestBody"]["content"]["application/json"]["schema"]["$ref"].endswith("/ClockInput")
    assert op["responses"]["200"]["content"]["application/json"]["schema"]["$ref"].endswith(
        "/ClockScoreResponse"
    )
    assert {"413", "429", "503", "default"} <= set(op["responses"])  # default — формат ошибок, включая 422
    for status in ("413", "429", "503"):
        schema = op["responses"][status]["content"]["application/json"]["schema"]
        assert schema["$ref"] == "#/components/schemas/ErrorResponse"
    assert op["responses"]["429"]["headers"]["Retry-After"]["schema"]["type"] == "integer"
