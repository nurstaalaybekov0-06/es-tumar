from __future__ import annotations

import httpx
import pytest
from fastapi import APIRouter, FastAPI, HTTPException
from pydantic import BaseModel

from app.errors import AppError
from app.main import create_app
from tests.conftest import ClientFactory, make_settings


class _Body(BaseModel):
    n: int


def _app_with_probe_routes() -> FastAPI:
    app = create_app(make_settings())
    router = APIRouter()

    @router.post("/api/_probe/validate")
    async def validate(body: _Body) -> dict[str, int]:
        return {"n": body.n}

    @router.get("/api/_probe/app-error")
    async def app_error() -> None:
        raise AppError(409, "SUPPORT_LEVEL_FORBIDS", "Сессии недоступны в этом режиме")

    @router.get("/api/_probe/server-error")
    async def server_error() -> None:
        raise RuntimeError("private-test-input")

    @router.get("/api/_probe/unauthorized")
    async def unauthorized() -> None:
        raise HTTPException(401, headers={"WWW-Authenticate": "Bearer"})

    app.include_router(router)
    return app


async def test_unknown_route_uses_error_format(client: httpx.AsyncClient) -> None:
    resp = await client.get("/api/does-not-exist")
    assert resp.status_code == 404
    assert resp.json() == {"detail": "Not Found", "code": "NOT_FOUND"}


async def test_method_not_allowed_preserves_allow(client: httpx.AsyncClient) -> None:
    resp = await client.post("/api/health")
    assert resp.status_code == 405
    assert resp.json() == {"detail": "Method Not Allowed", "code": "METHOD_NOT_ALLOWED"}
    assert resp.headers["allow"] == "GET"


async def test_validation_error_format(client_factory: ClientFactory) -> None:
    async with client_factory(_app_with_probe_routes()) as c:
        resp = await c.post("/api/_probe/validate", json={"n": "abc"})
    assert resp.status_code == 422
    assert resp.json() == {"detail": "Validation error", "code": "VALIDATION_ERROR"}


async def test_app_error_format(client_factory: ClientFactory) -> None:
    async with client_factory(_app_with_probe_routes()) as c:
        resp = await c.get("/api/_probe/app-error")
    assert resp.status_code == 409
    assert resp.json() == {"detail": "Сессии недоступны в этом режиме", "code": "SUPPORT_LEVEL_FORBIDS"}


async def test_http_error_preserves_authentication_header(client_factory: ClientFactory) -> None:
    async with client_factory(_app_with_probe_routes()) as c:
        resp = await c.get("/api/_probe/unauthorized")
    assert resp.status_code == 401
    assert resp.json() == {"detail": "Unauthorized", "code": "UNAUTHORIZED"}
    assert resp.headers["www-authenticate"] == "Bearer"


async def test_server_error_redacts_detail_and_keeps_cors(
    client_factory: ClientFactory, caplog: pytest.LogCaptureFixture
) -> None:
    origin = "https://es.example.app"
    async with client_factory(_app_with_probe_routes()) as c:
        resp = await c.get("/api/_probe/server-error", headers={"Origin": origin})
    assert resp.status_code == 500
    assert resp.json() == {"detail": "Internal Server Error", "code": "INTERNAL_SERVER_ERROR"}
    assert resp.headers["access-control-allow-origin"] == origin
    assert "INTERNAL_SERVER_ERROR" in caplog.text
    assert "private-test-input" not in caplog.text


async def test_openapi_documents_the_error_response(client_factory: ClientFactory) -> None:
    async with client_factory(_app_with_probe_routes()) as c:
        schema = (await c.get("/openapi.json")).json()
    responses = schema["paths"]["/api/_probe/validate"]["post"]["responses"]
    assert "422" not in responses
    assert responses["default"]["content"]["application/json"]["schema"] == {
        "$ref": "#/components/schemas/ErrorResponse"
    }
    assert set(schema["components"]["schemas"]["ErrorResponse"]["required"]) == {"detail", "code"}


async def test_cors_allows_only_configured_origins(client: httpx.AsyncClient) -> None:
    ok = await client.options(
        "/api/health",
        headers={"Origin": "https://es.example.app", "Access-Control-Request-Method": "GET"},
    )
    assert ok.headers.get("access-control-allow-origin") == "https://es.example.app"

    bad = await client.options(
        "/api/health",
        headers={"Origin": "https://evil.example.com", "Access-Control-Request-Method": "GET"},
    )
    assert bad.status_code == 400
    assert bad.json() == {"detail": "Disallowed CORS request", "code": "CORS_REJECTED"}
    assert "access-control-allow-origin" not in bad.headers

    simple = await client.get("/api/health", headers={"Origin": "https://evil.example.com"})
    assert "access-control-allow-origin" not in simple.headers
