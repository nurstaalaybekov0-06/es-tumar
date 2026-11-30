"""Задача 2.4: приглашения в круг заботы и участники (ТЗ 6.1, 10.2–10.3)."""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator

import httpx
import pytest

from app.main import create_app
from tests.api.conftest import client_for
from tests.api.test_recipients import WIZARD, FakeStorage, sql
from tests.auth import auth_header, verifier
from tests.conftest import make_settings

OWNER = uuid.uuid4()
SECOND = uuid.uuid4()
THIRD = uuid.uuid4()


@pytest.fixture
async def env(clean_db: str) -> AsyncIterator[tuple[httpx.AsyncClient, str, str]]:
    app = create_app(make_settings(DATABASE_URL=clean_db, PUBLIC_FRONTEND_URL="https://es.example.app"))
    app.state.token_verifier = verifier()
    app.state.storage = FakeStorage()
    async with app.router.lifespan_context(app), client_for(app) as c:
        resp = await c.post("/api/recipients", headers=auth_header(OWNER), json=WIZARD)
        yield c, clean_db, resp.json()["id"]


async def invite(c: httpx.AsyncClient, rid: str, user: uuid.UUID = OWNER) -> httpx.Response:
    return await c.post(f"/api/recipients/{rid}/invites", headers=auth_header(user))


def token_of(resp: httpx.Response) -> str:
    return resp.json()["url"].rsplit("/", 1)[1]


async def test_second_relative_joins_and_sees_recipient(env) -> None:
    c, url, rid = env
    resp = await invite(c, rid)
    assert resp.status_code == 201
    assert resp.json()["url"].startswith("https://es.example.app/invite/")
    token = token_of(resp)
    stored = await sql(url, "select token_hash from invites where recipient_id = :r", r=rid)
    assert stored[0][0] != token and len(stored[0][0]) == 64  # в БД — только хеш

    assert (await c.get(f"/api/recipients/{rid}", headers=auth_header(SECOND))).status_code == 404
    accepted = await c.post(f"/api/invites/{token}/accept", headers=auth_header(SECOND))
    assert accepted.status_code == 200
    assert accepted.json() == {"recipient_id": rid, "display_name": "Апа", "role": "member"}
    assert (await c.get(f"/api/recipients/{rid}", headers=auth_header(SECOND))).json()["role"] == "member"
    listed = (await c.get("/api/recipients", headers=auth_header(SECOND))).json()
    assert [r["id"] for r in listed] == [rid]


async def test_invite_is_single_use_but_rejoin_is_idempotent(env) -> None:
    c, _, rid = env
    token = token_of(await invite(c, rid))
    assert (await c.post(f"/api/invites/{token}/accept", headers=auth_header(SECOND))).status_code == 200
    again = await c.post(f"/api/invites/{token}/accept", headers=auth_header(SECOND))
    assert again.status_code == 200 and again.json()["role"] == "member"  # тот же человек — без ошибки
    other = await c.post(f"/api/invites/{token}/accept", headers=auth_header(THIRD))
    assert other.status_code == 400 and other.json()["code"] == "INVITE_INVALID"
    members = (await c.get(f"/api/recipients/{rid}/members", headers=auth_header(OWNER))).json()
    assert sorted(m["role"] for m in members) == ["member", "owner"]


async def test_owner_accepting_own_invite_keeps_owner_role(env) -> None:
    c, url, rid = env
    token = token_of(await invite(c, rid))
    resp = await c.post(f"/api/invites/{token}/accept", headers=auth_header(OWNER))
    assert resp.json()["role"] == "owner"
    assert await sql(url, "select used_at from invites where recipient_id = :r", r=rid) == [(None,)]


async def test_expired_and_unknown_invites(env) -> None:
    c, url, rid = env
    token = token_of(await invite(c, rid))
    await sql(
        url, "update invites set expires_at = now() - interval '1 minute' where recipient_id = :r", r=rid
    )
    expired = await c.post(f"/api/invites/{token}/accept", headers=auth_header(SECOND))
    assert expired.status_code == 400 and expired.json()["code"] == "INVITE_INVALID"
    assert (await c.post("/api/invites/unknown-token/accept", headers=auth_header(SECOND))).status_code == 400
    assert (await c.post(f"/api/invites/{token}/accept")).status_code == 401


async def test_only_owner_invites_and_removes(env) -> None:
    c, _, rid = env
    token = token_of(await invite(c, rid))
    await c.post(f"/api/invites/{token}/accept", headers=auth_header(SECOND))
    member_invite = await invite(c, rid, SECOND)
    assert member_invite.status_code == 403 and member_invite.json()["code"] == "OWNER_ONLY"
    assert (await invite(c, rid, THIRD)).status_code == 404

    # участник видит список, но не удаляет
    assert len((await c.get(f"/api/recipients/{rid}/members", headers=auth_header(SECOND))).json()) == 2
    assert (await c.get(f"/api/recipients/{rid}/members", headers=auth_header(THIRD))).status_code == 404
    assert (
        await c.delete(f"/api/recipients/{rid}/members/{OWNER}", headers=auth_header(SECOND))
    ).status_code == 403

    self_remove = await c.delete(f"/api/recipients/{rid}/members/{OWNER}", headers=auth_header(OWNER))
    assert self_remove.status_code == 400 and self_remove.json()["code"] == "CANNOT_REMOVE_OWNER"
    assert (
        await c.delete(f"/api/recipients/{rid}/members/{THIRD}", headers=auth_header(OWNER))
    ).status_code == 404
    assert (
        await c.delete(f"/api/recipients/{rid}/members/{SECOND}", headers=auth_header(OWNER))
    ).status_code == 204
    assert (await c.get(f"/api/recipients/{rid}", headers=auth_header(SECOND))).status_code == 404


async def test_members_list_shows_profile_names(env) -> None:
    c, _, rid = env
    await c.get("/api/me", headers=auth_header(OWNER, metadata={"full_name": "Нурлан"}))
    members = (await c.get(f"/api/recipients/{rid}/members", headers=auth_header(OWNER))).json()
    assert members[0]["full_name"] == "Нурлан" and members[0]["relation"] == "сын"
