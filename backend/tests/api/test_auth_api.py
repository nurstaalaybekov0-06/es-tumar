"""Задача 2.1: /api/me, доступ к кругу (404/403), токен устройства (401), лимит на пользователя.

ТЗ 4, 10.2, 10.7, 12.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime

import httpx
import pytest
from fastapi import APIRouter
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.api.deps import CurrentDevice, Member, Owner, UserRateLimiter
from app.config import database_connect_args
from app.main import create_app
from app.security import hash_token
from tests.api.conftest import client_for
from tests.auth import auth_header, verifier
from tests.conftest import make_settings

OWNER = uuid.UUID("10000000-0000-4000-8000-000000000001")
MEMBER = uuid.UUID("10000000-0000-4000-8000-000000000002")
STRANGER = uuid.UUID("10000000-0000-4000-8000-000000000003")
DEVICE_TOKEN = "device-token-for-tests-0123456789"


def _probe_router() -> APIRouter:
    router = APIRouter()

    @router.get("/api/_probe/member/{rid}")
    async def member(m: Member) -> dict[str, str]:
        return {"role": m.role}

    @router.delete("/api/_probe/owner/{rid}")
    async def owner(m: Owner) -> dict[str, str]:
        return {"role": m.role}

    @router.get("/api/_probe/device")
    async def device(d: CurrentDevice) -> dict[str, str]:
        return {"recipient_id": str(d.recipient_id)}

    return router


async def _seed(url: str) -> dict[str, uuid.UUID]:
    engine = create_async_engine(url, connect_args=database_connect_args(url))
    async with engine.begin() as conn:
        rid = (
            await conn.execute(
                text(
                    "insert into care_recipients "
                    "(display_name, full_name, consent_at, consent_by, created_by) "
                    "values ('Апа', 'Бурул', now(), :u, :u) returning id"
                ),
                {"u": OWNER},
            )
        ).scalar_one()
        other = (
            await conn.execute(
                text(
                    "insert into care_recipients "
                    "(display_name, full_name, consent_at, consent_by, created_by) "
                    "values ('Ата', 'Асан', now(), :u, :u) returning id"
                ),
                {"u": STRANGER},
            )
        ).scalar_one()
        await conn.execute(
            text(
                "insert into care_circle_members (recipient_id, user_id, role) "
                "values (:r, :o, 'owner'), (:r, :m, 'member')"
            ),
            {"r": rid, "o": OWNER, "m": MEMBER},
        )
        await conn.execute(
            text("insert into devices (recipient_id, token_hash) values (:r, :h)"),
            {"r": rid, "h": hash_token(DEVICE_TOKEN)},
        )
        await conn.execute(
            text("insert into devices (recipient_id, token_hash, revoked_at) values (:r, :h, :t)"),
            {"r": rid, "h": hash_token("revoked-" + DEVICE_TOKEN), "t": datetime.now(UTC)},
        )
    await engine.dispose()
    return {"rid": rid, "other": other}


@pytest.fixture
async def ctx(clean_db: str) -> AsyncIterator[tuple[httpx.AsyncClient, dict[str, uuid.UUID]]]:
    app = create_app(make_settings(DATABASE_URL=clean_db))
    app.state.token_verifier = verifier()
    app.include_router(_probe_router())
    ids = await _seed(clean_db)
    async with app.router.lifespan_context(app), client_for(app) as c:
        yield c, ids


async def test_me_requires_token() -> None:
    app = create_app(make_settings())
    app.state.token_verifier = verifier()
    async with app.router.lifespan_context(app), client_for(app) as c:
        for headers in (
            {},
            {"Authorization": "Bearer"},
            {"Authorization": "Basic abc"},
            {"Authorization": "Bearer x.y.z"},
        ):
            resp = await c.get("/api/me", headers=headers)
            assert resp.status_code == 401, headers
            assert resp.headers["www-authenticate"] == "Bearer"
            assert resp.json()["code"] in {"UNAUTHORIZED", "INVALID_TOKEN"}


async def test_me_creates_profile_from_jwt_and_patch(ctx) -> None:
    c, _ = ctx
    uid = uuid.uuid4()
    headers = auth_header(uid, metadata={"full_name": "Нурлан", "phone": "+996 555 123 456"})
    first = await c.get("/api/me", headers=headers)
    assert first.status_code == 200
    assert first.json() == {
        "id": str(uid),
        "full_name": "Нурлан",
        "phone": "+996 555 123 456",
        "locale": "ru",
        "email": "family@example.com",
        "telegram_linked": False,
    }
    assert (await c.get("/api/me", headers=headers)).json()["full_name"] == "Нурлан"  # не дублируется
    patched = await c.patch(
        "/api/me", headers=headers, json={"full_name": "Нурлан Б.", "locale": "ky", "phone": ""}
    )
    assert patched.status_code == 200
    assert patched.json()["full_name"] == "Нурлан Б."
    assert patched.json()["locale"] == "ky"
    assert patched.json()["phone"] is None


async def test_me_name_falls_back_to_email(ctx) -> None:
    c, _ = ctx
    resp = await c.get("/api/me", headers=auth_header(uuid.uuid4(), email="aigerim@example.com", metadata={}))
    assert resp.json()["full_name"] == "aigerim"


@pytest.mark.parametrize("body", [{"locale": "en"}, {"full_name": ""}, {"phone": "abc"}, {"extra": 1}])
async def test_me_patch_validation(ctx, body: dict) -> None:
    c, _ = ctx
    resp = await c.patch("/api/me", headers=auth_header(uuid.uuid4()), json=body)
    assert resp.status_code == 422


async def test_member_access_and_stranger_gets_404(ctx) -> None:
    c, ids = ctx
    rid, other = ids["rid"], ids["other"]
    assert (await c.get(f"/api/_probe/member/{rid}", headers=auth_header(OWNER))).json() == {"role": "owner"}
    assert (await c.get(f"/api/_probe/member/{rid}", headers=auth_header(MEMBER))).json() == {
        "role": "member"
    }
    stranger = await c.get(f"/api/_probe/member/{rid}", headers=auth_header(STRANGER))
    assert stranger.status_code == 404 and stranger.json()["code"] == "NOT_FOUND"
    # чужой и несуществующий подопечный неотличимы
    assert (await c.get(f"/api/_probe/member/{other}", headers=auth_header(OWNER))).status_code == 404
    assert (await c.get(f"/api/_probe/member/{uuid.uuid4()}", headers=auth_header(OWNER))).status_code == 404


async def test_owner_only(ctx) -> None:
    c, ids = ctx
    rid = ids["rid"]
    assert (await c.delete(f"/api/_probe/owner/{rid}", headers=auth_header(OWNER))).status_code == 200
    member = await c.delete(f"/api/_probe/owner/{rid}", headers=auth_header(MEMBER))
    assert member.status_code == 403 and member.json()["code"] == "OWNER_ONLY"
    assert (await c.delete(f"/api/_probe/owner/{rid}", headers=auth_header(STRANGER))).status_code == 404


async def test_device_token(ctx) -> None:
    c, ids = ctx
    ok = await c.get("/api/_probe/device", headers={"X-Device-Token": DEVICE_TOKEN})
    assert ok.status_code == 200 and ok.json() == {"recipient_id": str(ids["rid"])}
    for headers in ({}, {"X-Device-Token": "unknown"}, {"X-Device-Token": "revoked-" + DEVICE_TOKEN}):
        resp = await c.get("/api/_probe/device", headers=headers)
        assert resp.status_code == 401, headers
        assert resp.json()["code"] == "DEVICE_UNAUTHORIZED"


async def test_user_rate_limit(ctx) -> None:
    c, _ = ctx
    c._transport.app.state.user_rate_limiter = UserRateLimiter("3/minute")  # type: ignore[attr-defined]
    headers = auth_header(uuid.uuid4())
    for _ in range(3):
        assert (await c.get("/api/me", headers=headers)).status_code == 200
    limited = await c.get("/api/me", headers=headers)
    assert limited.status_code == 429 and limited.json()["code"] == "RATE_LIMITED"
    # лимит — на пользователя, а не общий
    assert (await c.get("/api/me", headers=auth_header(uuid.uuid4()))).status_code == 200
