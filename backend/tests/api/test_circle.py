"""Задача 2.4: приглашения в круг заботы и участники (ТЗ 6.1, 10.2–10.3)."""

from __future__ import annotations

import asyncio
import logging
import re
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import httpx
import pytest

from app.api.family import circle
from app.main import create_app
from app.security import hash_token, new_token
from tests.api.conftest import client_for
from tests.api.test_recipients import WIZARD, FakeStorage, sql
from tests.auth import auth_header, verifier
from tests.conftest import ClientFactory, make_settings

OWNER = uuid.uuid4()
SECOND = uuid.uuid4()
THIRD = uuid.uuid4()


@pytest.fixture
async def env(clean_db: str) -> AsyncIterator[tuple[httpx.AsyncClient, str, str]]:
    app = create_app(make_settings(DATABASE_URL=clean_db, PUBLIC_FRONTEND_URL="https://es.example.app/"))
    app.state.token_verifier = verifier()
    app.state.storage = FakeStorage()
    async with app.router.lifespan_context(app), client_for(app) as c:
        resp = await c.post("/api/recipients", headers=auth_header(OWNER), json=WIZARD)
        assert resp.status_code == 201
        yield c, clean_db, resp.json()["id"]


async def invite(c: httpx.AsyncClient, rid: str, user: uuid.UUID = OWNER) -> httpx.Response:
    return await c.post(f"/api/recipients/{rid}/invites", headers=auth_header(user))


def token_of(resp: httpx.Response) -> str:
    return resp.json()["url"].rsplit("/", 1)[1]


async def test_second_relative_joins_and_sees_recipient(env) -> None:
    c, url, rid = env
    before = datetime.now(UTC)
    resp = await invite(c, rid)
    assert resp.status_code == 201
    assert resp.headers["Cache-Control"] == "no-store"
    assert resp.json()["url"].startswith("https://es.example.app/invite/")
    token = token_of(resp)
    assert re.fullmatch(r"[A-Za-z0-9_-]{43}", token)
    expires_at = datetime.fromisoformat(resp.json()["expires_at"])
    assert before + timedelta(days=7) <= expires_at <= datetime.now(UTC) + timedelta(days=7)
    assert await sql(
        url, "select token_hash, expires_at, created_by from invites where recipient_id = :r", r=rid
    ) == [(hash_token(token), expires_at, OWNER)]

    assert (await c.get(f"/api/recipients/{rid}", headers=auth_header(SECOND))).status_code == 404
    accepted = await c.post(f"/api/invites/{token}/accept", headers=auth_header(SECOND))
    assert accepted.status_code == 200
    assert accepted.json() == {"recipient_id": rid, "display_name": "Апа", "role": "member"}
    assert accepted.headers["Cache-Control"] == "no-store"
    assert token not in accepted.text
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
    assert resp.status_code == 200 and resp.json()["role"] == "owner"
    assert await sql(url, "select used_at, used_by from invites where recipient_id = :r", r=rid) == [
        (None, None)
    ]
    assert (await c.post(f"/api/invites/{token}/accept", headers=auth_header(SECOND))).status_code == 200
    other = await c.post(f"/api/invites/{token}/accept", headers=auth_header(OWNER))
    assert other.status_code == 400 and other.json()["code"] == "INVITE_INVALID"
    assert (await c.get(f"/api/recipients/{rid}", headers=auth_header(OWNER))).json()["role"] == "owner"


async def test_expired_and_unknown_invites(env) -> None:
    c, url, rid = env
    token = token_of(await invite(c, rid))
    await sql(
        url, "update invites set expires_at = now() - interval '1 minute' where recipient_id = :r", r=rid
    )
    expired = await c.post(f"/api/invites/{token}/accept", headers=auth_header(SECOND))
    assert expired.status_code == 400 and expired.json()["code"] == "INVITE_INVALID"
    unknown = await c.post(f"/api/invites/{new_token()}/accept", headers=auth_header(SECOND))
    malformed = await c.post("/api/invites/unknown-token/accept", headers=auth_header(SECOND))
    owner = await c.post(f"/api/invites/{token}/accept", headers=auth_header(OWNER))
    for response in (unknown, malformed, owner):
        assert response.status_code == 400 and response.json() == expired.json()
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
    assert (
        await c.delete(f"/api/recipients/{rid}/members/{OWNER}", headers=auth_header(THIRD))
    ).status_code == 404
    retry = await c.post(f"/api/invites/{token}/accept", headers=auth_header(SECOND))
    assert retry.status_code == 400 and retry.json()["code"] == "INVITE_INVALID"
    assert (await c.get(f"/api/recipients/{rid}", headers=auth_header(SECOND))).status_code == 404
    assert (await c.get(f"/api/recipients/{rid}", headers=auth_header(OWNER))).json()["role"] == "owner"


async def test_members_list_shows_profile_names(env) -> None:
    c, url, rid = env
    await c.get("/api/me", headers=auth_header(OWNER, metadata={"full_name": "Нурлан"}))
    token = token_of(await invite(c, rid))
    path = f"/api/invites/{token}/accept"
    accepted = await c.post(path, headers=auth_header(SECOND, metadata={"full_name": "  Айгүл  "}))
    assert accepted.status_code == 200
    retry = await c.post(path, headers=auth_header(SECOND, metadata={"full_name": "Устаревшее имя"}))
    assert retry.status_code == 200
    members = (await c.get(f"/api/recipients/{rid}/members", headers=auth_header(OWNER))).json()
    by_id = {member["user_id"]: member for member in members}
    assert by_id[str(OWNER)]["full_name"] == "Нурлан" and by_id[str(OWNER)]["relation"] == "сын"
    assert by_id[str(SECOND)]["full_name"] == "Айгүл"
    assert await sql(url, "select full_name from profiles where id = :u", u=SECOND) == [("Айгүл",)]


@pytest.mark.parametrize("same_user", [False, True])
async def test_concurrent_accepts_of_same_link(env, same_user: bool) -> None:
    c, url, rid = env
    token = token_of(await invite(c, rid))
    path = f"/api/invites/{token}/accept"
    users = [SECOND, SECOND if same_user else THIRD]
    responses = await asyncio.gather(*(c.post(path, headers=auth_header(user)) for user in users))
    assert sorted(r.status_code for r in responses) == ([200, 200] if same_user else [200, 400])
    winner = users[next(i for i, response in enumerate(responses) if response.status_code == 200)]
    assert await sql(url, "select used_by from invites where token_hash = :h", h=hash_token(token)) == [
        (winner,)
    ]
    assert await sql(
        url, "select user_id from care_circle_members where recipient_id = :r and role = 'member'", r=rid
    ) == [(winner,)]
    for result in responses:
        if result.status_code == 400:
            assert result.json()["code"] == "INVITE_INVALID"


async def test_concurrent_accepts_of_different_links_by_same_user(env) -> None:
    c, url, rid = env
    tokens = [token_of(await invite(c, rid)), token_of(await invite(c, rid))]
    responses = await asyncio.gather(
        *(c.post(f"/api/invites/{token}/accept", headers=auth_header(SECOND)) for token in tokens)
    )
    assert [response.status_code for response in responses] == [200, 200]
    assert await sql(
        url, "select user_id from care_circle_members where recipient_id = :r and role = 'member'", r=rid
    ) == [(SECOND,)]
    remaining = await sql(
        url, "select token_hash from invites where recipient_id = :r and used_at is null", r=rid
    )
    assert len(remaining) == 1
    token = next(token for token in tokens if hash_token(token) == remaining[0][0])
    assert (await c.post(f"/api/invites/{token}/accept", headers=auth_header(THIRD))).status_code == 200


async def test_failed_profile_creation_leaves_invite_unused(env, monkeypatch: pytest.MonkeyPatch) -> None:
    c, url, rid = env
    token = token_of(await invite(c, rid))
    path = f"/api/invites/{token}/accept"

    async def fail(*_args: object) -> None:
        raise RuntimeError("profile unavailable")

    with monkeypatch.context() as patch:
        patch.setattr(circle, "_profile", fail)
        response = await c.post(path, headers=auth_header(SECOND))
    assert response.status_code == 500 and token not in response.text
    assert await sql(url, "select used_at, used_by from invites where recipient_id = :r", r=rid) == [
        (None, None)
    ]
    assert (await c.get(f"/api/recipients/{rid}", headers=auth_header(SECOND))).status_code == 404
    assert (await c.post(path, headers=auth_header(SECOND))).status_code == 200


async def test_owner_cannot_remove_another_owner(env) -> None:
    c, url, rid = env
    await sql(
        url,
        "insert into care_circle_members (recipient_id, user_id, role) values (:r, :u, 'owner')",
        r=rid,
        u=SECOND,
    )
    removal = await c.delete(f"/api/recipients/{rid}/members/{SECOND}", headers=auth_header(OWNER))
    assert removal.status_code == 400 and removal.json()["code"] == "CANNOT_REMOVE_OWNER"
    assert (await c.get(f"/api/recipients/{rid}", headers=auth_header(SECOND))).json()["role"] == "owner"


async def test_member_of_different_circle_cannot_be_removed_via_wrong_recipient(env) -> None:
    c, _, rid = env
    other = await c.post("/api/recipients", headers=auth_header(OWNER), json=WIZARD)
    assert other.status_code == 201
    other_id = other.json()["id"]
    token = token_of(await invite(c, other_id))
    assert (await c.post(f"/api/invites/{token}/accept", headers=auth_header(SECOND))).status_code == 200
    assert (
        await c.delete(f"/api/recipients/{rid}/members/{SECOND}", headers=auth_header(OWNER))
    ).status_code == 404
    assert (await c.get(f"/api/recipients/{other_id}", headers=auth_header(SECOND))).status_code == 200

    path = f"/api/recipients/{other_id}/members/{SECOND}"
    removals = await asyncio.gather(*(c.delete(path, headers=auth_header(OWNER)) for _ in range(2)))
    assert sorted(r.status_code for r in removals) == [204, 404]


async def test_malformed_invites_do_not_echo_token_and_count_towards_rate_limit(
    client_factory: ClientFactory,
) -> None:
    app = create_app(make_settings(USER_RATE_LIMIT="2/minute"))
    app.state.token_verifier = verifier()
    token = "invalid-secret-token"
    async with client_factory(app) as c:
        path = f"/api/invites/{token}/accept"
        for url in (path, f"{path}/"):
            response = await c.post(url, headers=auth_header(SECOND))
            assert response.status_code == 400 and response.json()["code"] == "INVITE_INVALID"
            assert token not in response.text and "location" not in response.headers
        limited = await c.post(path, headers=auth_header(SECOND))
        assert limited.status_code == 429 and limited.json()["code"] == "RATE_LIMITED"


def test_uvicorn_omits_invite_requests_from_logs(caplog: pytest.LogCaptureFixture) -> None:
    create_app(make_settings())
    token = new_token()
    path = f"/api/invites/{token}/accept"
    access = logging.getLogger("uvicorn.access")
    trace = logging.getLogger("uvicorn.asgi")
    access_format = '%s - "%s %s HTTP/%s" %d'
    with caplog.at_level(logging.DEBUG):
        access.info(access_format, "127.0.0.1", "POST", path, "1.1", 400)
        access.info(access_format, "127.0.0.1", "GET", "/api/health", "1.1", 200)
        trace.debug("%s [%d] Started scope=%s", "ASGI", 1, {"path": path, "raw_path": path.encode()})
        trace.debug("%s [%d] Started scope=%s", "ASGI", 2, {"path": "/api/health"})
    assert token not in caplog.text
    assert "/api/health" in caplog.text
    assert len([record for record in caplog.records if record.name.startswith("uvicorn.")]) == 2
