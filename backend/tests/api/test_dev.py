"""Задача 1.7: dev-эндпоинты сбора цифр (ТЗ 8.1.6, 10.1) — только при DEV_TOOLS=true."""

from __future__ import annotations

import pytest

from app.main import create_app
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


@pytest.mark.parametrize(
    "body",
    [
        {**SAMPLE, "label": 10},
        {**SAMPLE, "strokes": []},
        {**SAMPLE, "author": "x" * 65},
        {**SAMPLE, "strokes": [[[1, 1, i] for i in range(2001)]]},
        {**SAMPLE, "extra": 1},
    ],
)
async def test_digit_sample_validation(body: dict) -> None:
    app = create_app(make_settings(DEV_TOOLS=True))
    async with app.router.lifespan_context(app), client_for(app) as c:
        resp = await c.post("/api/dev/digit-samples", json=body)
    assert resp.status_code == 422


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
