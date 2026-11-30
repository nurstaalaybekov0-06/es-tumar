from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel

from app.errors import AppError
from app.main import create_app
from tests.conftest import make_settings


class _Body(BaseModel):
    n: int


def _app_with_probe_routes():
    app = create_app(make_settings())
    router = APIRouter()

    @router.post("/api/_probe/validate")
    async def validate(body: _Body) -> dict[str, int]:
        return {"n": body.n}

    @router.get("/api/_probe/app-error")
    async def app_error() -> None:
        raise AppError(409, "SUPPORT_LEVEL_FORBIDS", "Сессии недоступны в этом режиме")

    app.include_router(router)
    return app


async def test_unknown_route_uses_error_format(client) -> None:
    resp = await client.get("/api/does-not-exist")
    assert resp.status_code == 404
    assert resp.json() == {"detail": "Not Found", "code": "NOT_FOUND"}


async def test_validation_error_format(client_factory) -> None:
    async with client_factory(_app_with_probe_routes()) as c:
        resp = await c.post("/api/_probe/validate", json={"n": "abc"})
    assert resp.status_code == 422
    body = resp.json()
    assert body["code"] == "VALIDATION_ERROR"
    assert isinstance(body["detail"], str)
    assert body["errors"][0]["loc"] == ["body", "n"]


async def test_app_error_format(client_factory) -> None:
    async with client_factory(_app_with_probe_routes()) as c:
        resp = await c.get("/api/_probe/app-error")
    assert resp.status_code == 409
    assert resp.json() == {"detail": "Сессии недоступны в этом режиме", "code": "SUPPORT_LEVEL_FORBIDS"}


async def test_cors_allows_only_configured_origins(client) -> None:
    ok = await client.options(
        "/api/health",
        headers={"Origin": "https://es.example.app", "Access-Control-Request-Method": "GET"},
    )
    assert ok.headers.get("access-control-allow-origin") == "https://es.example.app"

    bad = await client.options(
        "/api/health",
        headers={"Origin": "https://evil.example.com", "Access-Control-Request-Method": "GET"},
    )
    assert "access-control-allow-origin" not in bad.headers

    simple = await client.get("/api/health", headers={"Origin": "https://evil.example.com"})
    assert "access-control-allow-origin" not in simple.headers
