"""Задача 1.7: POST /api/public/clock/score (ТЗ 7.1, 8.1.3, 8.1.7, 10.1, 12)."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator

import httpx
import pytest

from app.api.public import get_recognizer
from app.main import create_app
from app.services.clock.recognizer import LabelHintRecognizer
from app.services.clock.synthetic import make_clock
from tests.api.conftest import client_for, count_rows
from tests.conftest import UNREACHABLE_DATABASE_URL, make_settings

URL = "/api/public/clock/score"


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
    assert len(raw) > 1024 * 1024
    resp = await client.post(URL, content=raw, headers={"content-type": "application/json"})
    assert resp.status_code == 413
    assert resp.json() == {"detail": "Request body too large", "code": "PAYLOAD_TOO_LARGE"}


async def test_chunked_body_over_1mb_is_413(client: httpx.AsyncClient) -> None:
    chunk = b" " * 65_536

    async def stream():
        yield b'{"canvas":'
        for _ in range(20):  # ~1.3 МБ без Content-Length
            yield chunk

    resp = await client.post(URL, content=stream(), headers={"content-type": "application/json"})
    assert resp.status_code == 413


async def test_rate_limit_30_per_hour(client: httpx.AsyncClient) -> None:
    small = payload(hands=())
    for _ in range(30):
        assert (await client.post(URL, json=small)).status_code == 200
    resp = await client.post(URL, json=small)
    assert resp.status_code == 429
    assert resp.json()["code"] == "RATE_LIMITED"
    assert "retry-after" in resp.headers


async def test_works_without_database() -> None:
    # Гостевая оценка не пишет в БД (ТЗ 7.1, 15.2): работает даже при недоступной базе.
    app = create_app(make_settings(DATABASE_URL=UNREACHABLE_DATABASE_URL))
    app.dependency_overrides[get_recognizer] = LabelHintRecognizer
    async with app.router.lifespan_context(app), client_for(app) as c:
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


async def test_openapi_describes_clock_score(client: httpx.AsyncClient) -> None:
    spec = (await client.get("/openapi.json")).json()
    op = spec["paths"][URL]["post"]
    assert op["requestBody"]["content"]["application/json"]["schema"]["$ref"].endswith("/ClockInput")
    assert op["responses"]["200"]["content"]["application/json"]["schema"]["$ref"].endswith(
        "/ClockScoreResponse"
    )
    assert {"413", "429", "503", "default"} <= set(op["responses"])  # default — формат ошибок, включая 422
