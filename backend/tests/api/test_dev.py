"""Задача 1.7: dev-эндпоинты сбора цифр (ТЗ 8.1.6, 10.1) — только при DEV_TOOLS=true."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from unittest.mock import create_autospec
from uuid import UUID

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.api import dev
from app.db import get_session
from app.main import create_app
from app.middleware import MAX_JSON_BODY
from app.models import DigitSample
from app.scripts.export_openapi import main as export_openapi
from tests.api.conftest import client_for
from tests.conftest import make_settings

SAMPLE = {"label": 7, "strokes": [[[10, 10, 0], [30, 10, 16], [18, 40, 32]]], "author": "tester-1"}


@pytest.mark.parametrize(
    ("method", "path"), [("post", "/api/dev/digit-samples"), ("get", "/api/dev/digit-samples/export")]
)
async def test_dev_endpoints_hidden_without_flag(method: str, path: str) -> None:
    app = create_app(make_settings(DEV_TOOLS=False))
    async with app.router.lifespan_context(app), client_for(app) as c:
        resp = await c.request(method, path, json=SAMPLE if method == "post" else None)
    assert resp.status_code == 404
    assert resp.json()["code"] == "NOT_FOUND"


async def test_disabled_dev_routes_match_unknown_route() -> None:
    app = create_app(make_settings(DEV_TOOLS=False))
    async with client_for(app) as c:
        missing = await c.get("/api/does-not-exist")
        options = [
            ("POST", "/api/dev/digit-samples", b"{"),
            ("POST", "/api/dev/digit-samples/", b""),
            ("POST", "/api/dev/digit-samples", b" " * (MAX_JSON_BODY + 1)),
            ("GET", "/api/dev/digit-samples", b""),
            ("POST", "/api/dev/digit-samples/export", b""),
        ]
        for method, path, body in options:
            resp = await c.request(method, path, content=body, headers={"content-type": "application/json"})
            assert resp.status_code == 404
            assert resp.json() == missing.json()
    assert all(not path.startswith("/api/dev/") for path in app.openapi()["paths"])


def test_openapi_export_keeps_dev_routes_off(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("DEV_TOOLS", "true")
    export_openapi()
    schema = json.loads(capsys.readouterr().out)
    assert all(not path.startswith("/api/dev/") for path in schema["paths"])
    assert "/api/public/clock/score" in schema["paths"]


@pytest.mark.parametrize(
    "body",
    [
        {**SAMPLE, "label": 10},
        {**SAMPLE, "label": True},
        {**SAMPLE, "label": "7"},
        {**SAMPLE, "strokes": []},
        {**SAMPLE, "strokes": [[]]},
        {**SAMPLE, "strokes": [[[10, 20], [20, 30, 0]]]},
        {**SAMPLE, "strokes": [[["10", 20]]]},
        {**SAMPLE, "strokes": [[[float("nan"), 20]]]},
        {**SAMPLE, "strokes": [[[10, float("inf")]]]},
        {**SAMPLE, "author": "x" * 65},
        {**SAMPLE, "author": "bad\0author"},
        {**SAMPLE, "author": "\ud800"},
        {**SAMPLE, "strokes": [[[1, 1, i] for i in range(2001)]]},
        {**SAMPLE, "strokes": [[[1, 1, i] for i in range(1001)]] * 2},
        {**SAMPLE, "strokes": [[[1, 1]]] * 21},
        {**SAMPLE, "extra": 1},
    ],
)
async def test_digit_sample_validation(body: dict) -> None:
    app = create_app(make_settings(DEV_TOOLS=True))
    async with app.router.lifespan_context(app), client_for(app) as c:
        resp = await c.post(
            "/api/dev/digit-samples", content=json.dumps(body), headers={"content-type": "application/json"}
        )
    assert resp.status_code == 422
    assert resp.json()["code"] == "VALIDATION_ERROR"


@pytest.mark.parametrize("count", [0, 2])
async def test_streamed_export_format(count: int) -> None:
    app = create_app(make_settings(DEV_TOOLS=True))
    created_at = datetime(2026, 11, 30, tzinfo=UTC)
    session = create_autospec(AsyncSession, instance=True)
    closed = False

    async def stored_samples() -> AsyncIterator[DigitSample]:
        for i in range(count):
            assert not closed
            yield DigitSample(id=UUID(int=i), created_at=created_at, **SAMPLE)

    async def session_dependency() -> AsyncIterator[AsyncSession]:
        nonlocal closed
        session.stream_scalars.return_value = stored_samples()
        try:
            yield session
        finally:
            closed = True

    app.dependency_overrides[get_session] = session_dependency
    async with client_for(app) as c:
        resp = await c.get("/api/dev/digit-samples/export")
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "application/json"
    assert resp.json() == [
        {**SAMPLE, "id": str(UUID(int=i)), "created_at": "2026-11-30T00:00:00Z"} for i in range(count)
    ]
    assert closed


async def test_save_and_export_digit_samples(clean_db: str) -> None:
    app = create_app(make_settings(DATABASE_URL=clean_db, DEV_TOOLS=True))
    async with app.router.lifespan_context(app), client_for(app) as c:
        created = await c.post("/api/dev/digit-samples", json=SAMPLE)
        assert created.status_code == 201
        exported = (await c.get("/api/dev/digit-samples/export")).json()
    assert len(exported) == 1
    assert exported[0]["id"] == created.json()["id"]
    assert exported[0]["label"] == 7
    assert exported[0]["strokes"] == SAMPLE["strokes"]
    assert exported[0]["author"] == "tester-1"


async def test_export_is_limited_and_ordered(clean_db: str, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(dev, "MAX_EXPORT", 2)
    app = create_app(make_settings(DATABASE_URL=clean_db, DEV_TOOLS=True))
    async with app.router.lifespan_context(app), client_for(app) as c:
        async with app.state.sessionmaker() as session:
            created_at = datetime(2026, 11, 30, tzinfo=UTC)
            session.add_all(DigitSample(id=UUID(int=i), created_at=created_at, **SAMPLE) for i in (3, 1, 2))
            await session.commit()
        resp = await c.get("/api/dev/digit-samples/export")
    assert resp.status_code == 200
    assert [row["id"] for row in resp.json()] == [str(UUID(int=1)), str(UUID(int=2))]
