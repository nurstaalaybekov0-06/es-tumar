from __future__ import annotations

import httpx

from app import __version__
from app.main import create_app
from tests.conftest import UNREACHABLE_DATABASE_URL, make_settings, requires_db


@requires_db
async def test_health_ok_with_database(client: httpx.AsyncClient) -> None:
    resp = await client.get("/api/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok", "db": "ok", "version": __version__}


async def test_health_reports_unreachable_database(client_factory) -> None:
    app = create_app(make_settings(DATABASE_URL=UNREACHABLE_DATABASE_URL))
    async with client_factory(app) as c:
        resp = await c.get("/api/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["db"] == "error"
    assert body["status"] == "degraded"


async def test_openapi_schema_available(client: httpx.AsyncClient) -> None:
    resp = await client.get("/openapi.json")
    assert resp.status_code == 200
    assert "/api/health" in resp.json()["paths"]
