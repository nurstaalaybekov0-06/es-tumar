"""Задача 2.3: код привязки, /device/pair, устройства, /device/me, согласие, heartbeat.

ТЗ 4.3, 10.3, 10.6.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import httpx
import pytest

from app.main import create_app
from app.ratelimit import limiter
from tests.api.conftest import client_for
from tests.api.test_recipients import WIZARD, FakeStorage, sql
from tests.auth import auth_header, verifier
from tests.conftest import make_settings

OWNER = uuid.uuid4()
MEMBER = uuid.uuid4()
STRANGER = uuid.uuid4()


@pytest.fixture
async def env(clean_db: str) -> AsyncIterator[tuple[httpx.AsyncClient, str]]:
    limiter.reset()
    app = create_app(make_settings(DATABASE_URL=clean_db, PUBLIC_FRONTEND_URL="https://es.example.app"))
    app.state.token_verifier = verifier()
    app.state.storage = FakeStorage()
    async with app.router.lifespan_context(app), client_for(app) as c:
        yield c, clean_db


async def new_recipient(c: httpx.AsyncClient, user: uuid.UUID = OWNER, **over: object) -> str:
    resp = await c.post("/api/recipients", headers=auth_header(user), json={**WIZARD, **over})
    assert resp.status_code == 201
    return resp.json()["id"]


async def code_for(c: httpx.AsyncClient, rid: str, user: uuid.UUID = OWNER) -> dict:
    resp = await c.post(f"/api/recipients/{rid}/pairing-code", headers=auth_header(user))
    assert resp.status_code == 201, resp.text
    return resp.json()


async def pair(c: httpx.AsyncClient, code: str, label: str | None = "Телефон Апа") -> httpx.Response:
    return await c.post(
        "/api/device/pair", json={"code": code, "label": label}, headers={"User-Agent": "Android Chrome"}
    )


async def test_full_pairing_flow(env) -> None:
    c, url = env
    rid = await new_recipient(c)
    code = await code_for(c, rid)
    assert len(code["code"]) == 6 and code["code"].isdigit()
    assert code["pair_url"] == f"https://es.example.app/app/pair?code={code['code']}"
    expires = datetime.fromisoformat(code["expires_at"])
    assert timedelta(minutes=14) < expires - datetime.now(UTC) <= timedelta(minutes=15)

    resp = await pair(c, code["code"])
    assert resp.status_code == 200
    body = resp.json()
    assert body["recipient"] == {"id": rid, "display_name": "Апа", "locale": "ky"}
    token = body["device_token"]
    assert len(token) >= 40
    stored = await sql(
        url, "select token_hash, label, user_agent from devices where recipient_id = :r", r=rid
    )
    assert stored[0][0] != token and len(stored[0][0]) == 64  # в БД — только SHA-256
    assert stored[0][1:] == ("Телефон Апа", "Android Chrome")

    me = await c.get("/api/device/me", headers={"X-Device-Token": token})
    assert me.status_code == 200
    assert me.json()["display_name"] == "Апа" and me.json()["consent_given"] is False


async def test_code_is_single_use_and_expires(env) -> None:
    c, url = env
    rid = await new_recipient(c)
    code = (await code_for(c, rid))["code"]
    assert (await pair(c, code)).status_code == 200
    reused = await pair(c, code)
    assert reused.status_code == 400 and reused.json()["code"] == "PAIRING_CODE_INVALID"

    expired = (await code_for(c, rid))["code"]
    await sql(
        url, "update pairing_codes set expires_at = now() - interval '1 minute' where code = :c", c=expired
    )
    assert (await pair(c, expired)).json()["code"] == "PAIRING_CODE_INVALID"
    assert (await pair(c, "000000" if code != "000000" else "111111")).status_code == 400


@pytest.mark.parametrize("code", ["12345", "1234567", "abcdef", ""])
async def test_code_format_validation(env, code: str) -> None:
    c, _ = env
    assert (await pair(c, code)).status_code == 422


async def test_pair_rate_limit_5_per_10_minutes(env) -> None:
    c, _ = env
    for _ in range(5):
        assert (await pair(c, "999999")).status_code == 400
    limited = await pair(c, "999999")
    assert limited.status_code == 429 and limited.json()["code"] == "RATE_LIMITED"
    assert int(limited.headers["retry-after"]) > 0


async def test_expired_codes_are_cleaned_before_insert(env) -> None:
    c, url = env
    rid = await new_recipient(c)
    await sql(
        url,
        "insert into pairing_codes (recipient_id, code, created_by, expires_at) "
        "values (:r, '424242', :u, :e)",
        r=rid, u=OWNER, e=datetime.now(UTC) - timedelta(minutes=1),
    )  # fmt: skip
    await code_for(c, rid)
    assert await sql(url, "select count(*) from pairing_codes where code = '424242'") == [(0,)]


async def test_member_can_pair_and_revoke_stranger_404(env) -> None:
    c, url = env
    rid = await new_recipient(c)
    await sql(
        url,
        "insert into care_circle_members (recipient_id, user_id, role) values (:r, :u, 'member')",
        r=rid,
        u=MEMBER,
    )
    token = (await pair(c, (await code_for(c, rid, MEMBER))["code"])).json()["device_token"]
    devices = (await c.get(f"/api/recipients/{rid}/devices", headers=auth_header(MEMBER))).json()
    assert len(devices) == 1 and devices[0]["label"] == "Телефон Апа"
    assert (
        await c.post(f"/api/recipients/{rid}/pairing-code", headers=auth_header(STRANGER))
    ).status_code == 404
    assert (await c.get(f"/api/recipients/{rid}/devices", headers=auth_header(STRANGER))).status_code == 404
    device_id = devices[0]["id"]
    assert (
        await c.delete(f"/api/recipients/{rid}/devices/{device_id}", headers=auth_header(STRANGER))
    ).status_code == 404

    revoked = await c.delete(f"/api/recipients/{rid}/devices/{device_id}", headers=auth_header(MEMBER))
    assert revoked.status_code == 204
    resp = await c.get("/api/device/me", headers={"X-Device-Token": token})
    assert resp.status_code == 401 and resp.json()["code"] == "DEVICE_UNAUTHORIZED"
    assert (await c.get(f"/api/recipients/{rid}/devices", headers=auth_header(OWNER))).json() == []
    assert (
        await c.delete(f"/api/recipients/{rid}/devices/{device_id}", headers=auth_header(OWNER))
    ).status_code == 404


async def test_device_of_other_recipient_cannot_be_revoked_via_wrong_rid(env) -> None:
    c, _ = env
    rid_a = await new_recipient(c)
    rid_b = await new_recipient(c, display_name="Ата")
    await pair(c, (await code_for(c, rid_b))["code"])
    device_b = (await c.get(f"/api/recipients/{rid_b}/devices", headers=auth_header(OWNER))).json()[0]["id"]
    assert (
        await c.delete(f"/api/recipients/{rid_a}/devices/{device_b}", headers=auth_header(OWNER))
    ).status_code == 404


async def test_device_sees_only_its_recipient(env) -> None:
    c, _ = env
    rid_a = await new_recipient(c)
    rid_b = await new_recipient(c, user=STRANGER, display_name="Ата", locale="ru")
    token_a = (await pair(c, (await code_for(c, rid_a))["code"])).json()["device_token"]
    token_b = (await pair(c, (await code_for(c, rid_b, STRANGER))["code"])).json()["device_token"]
    assert (await c.get("/api/device/me", headers={"X-Device-Token": token_a})).json()["id"] == rid_a
    assert (await c.get("/api/device/me", headers={"X-Device-Token": token_b})).json()["id"] == rid_b
    # токен устройства не даёт доступа к кабинету семьи
    assert (
        await c.get(f"/api/recipients/{rid_a}", headers={"Authorization": f"Bearer {token_a}"})
    ).status_code == 401


async def test_consent_and_heartbeat(env) -> None:
    c, url = env
    rid = await new_recipient(c)
    token = (await pair(c, (await code_for(c, rid))["code"])).json()["device_token"]
    h = {"X-Device-Token": token}
    assert (await c.post("/api/device/consent", headers=h)).status_code == 204
    first = await sql(url, "select device_consent_at from care_recipients where id = :r", r=rid)
    assert (await c.post("/api/device/consent", headers=h)).status_code == 204
    assert await sql(url, "select device_consent_at from care_recipients where id = :r", r=rid) == first
    assert (await c.get("/api/device/me", headers=h)).json()["consent_given"] is True

    beat = await c.post("/api/device/heartbeat", headers=h, json={"client_ts": datetime.now(UTC).isoformat()})
    assert beat.status_code == 200 and beat.json() == {"geofence_state": "unknown"}
    seen = await sql(
        url,
        "select r.last_seen_at is not null, d.last_seen_at is not null from care_recipients r "
        "join devices d on d.recipient_id = r.id where r.id = :r",
        r=rid,
    )
    assert seen == [(True, True)]
    assert (await c.post("/api/device/heartbeat", headers=h, json={"lat": 42.8})).status_code == 422
    assert (await c.post("/api/device/heartbeat", json={})).status_code == 401


async def test_checked_in_today(env) -> None:
    c, url = env
    rid = await new_recipient(c)
    token = (await pair(c, (await code_for(c, rid))["code"])).json()["device_token"]
    await sql(url, "update care_recipients set last_checkin_at = now() where id = :r", r=rid)
    assert (await c.get("/api/device/me", headers={"X-Device-Token": token})).json()[
        "checked_in_today"
    ] is True
    await sql(
        url, "update care_recipients set last_checkin_at = now() - interval '2 days' where id = :r", r=rid
    )
    assert (await c.get("/api/device/me", headers={"X-Device-Token": token})).json()[
        "checked_in_today"
    ] is False
