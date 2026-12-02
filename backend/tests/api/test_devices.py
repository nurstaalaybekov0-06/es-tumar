"""Задача 2.3: код привязки, /device/pair, устройства, /device/me, согласие, heartbeat.

ТЗ 4.3, 10.3, 10.6.
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from unittest.mock import Mock
from zoneinfo import ZoneInfo

import httpx
import pytest

from app.api import device
from app.api.family import devices
from app.main import create_app
from app.middleware import MAX_JSON_BODY
from app.models import CareRecipient
from app.security import hash_token
from tests.api.conftest import client_for
from tests.api.test_recipients import WIZARD, FakeStorage, sql
from tests.auth import auth_header, verifier
from tests.conftest import make_settings

PAIR_URL = "/api/device/pair"
OWNER = uuid.uuid4()
MEMBER = uuid.uuid4()
STRANGER = uuid.uuid4()


@pytest.fixture
async def env(clean_db: str) -> AsyncIterator[tuple[httpx.AsyncClient, str]]:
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
    assert resp.headers["cache-control"] == "no-store"
    return resp.json()


async def pair(c: httpx.AsyncClient, code: str, label: str | None = "Телефон Апа") -> httpx.Response:
    return await c.post(
        PAIR_URL, json={"code": code, "label": label}, headers={"User-Agent": "Android Chrome"}
    )


async def test_full_pairing_flow(env) -> None:
    c, url = env
    rid = await new_recipient(c)
    code = await code_for(c, rid)
    assert len(code["code"]) == 6 and code["code"].isdigit()
    assert code["pair_url"] == f"https://es.example.app/app/pair?code={code['code']}"
    expires = datetime.fromisoformat(code["expires_at"])
    assert timedelta(minutes=14) < expires - datetime.now(UTC) <= timedelta(minutes=15)

    resp = await pair(c, code["code"], "  Телефон Апа  ")
    assert resp.status_code == 200
    assert resp.headers["cache-control"] == "no-store"
    body = resp.json()
    assert body["recipient"] == {"id": rid, "display_name": "Апа", "locale": "ky"}
    token = body["device_token"]
    assert len(token) >= 40
    stored = await sql(
        url, "select token_hash, label, user_agent from devices where recipient_id = :r", r=rid
    )
    assert stored[0][0] == hash_token(token)
    assert stored[0][1:] == ("Телефон Апа", "Android Chrome")

    me = await c.get("/api/device/me", headers={"X-Device-Token": token})
    assert me.status_code == 200
    assert me.headers["cache-control"] == "no-store"
    assert me.json() == {
        "id": rid,
        "display_name": "Апа",
        "locale": "ky",
        "grammatical_gender": WIZARD.get("grammatical_gender"),
        "timezone": "Asia/Bishkek",
        "home_address": None,
        "home_lat": None,
        "home_lng": None,
        "support_level": WIZARD["support_level"],
        "wears_glasses": WIZARD.get("wears_glasses", False),
        "hearing_aid": WIZARD.get("hearing_aid", False),
        "show_results_to_elder": False,
        "checkin_enabled": WIZARD["support_level"] != "supervised",  # ТЗ 8.19
        "checkin_deadline": "11:00:00",
        "checked_in_today": False,
        "fall_detection_enabled": False,
        "consent_given": False,
        "test_due": True,
        "practiced_today": False,
        "screenings_done": 0,
        "messages": [],
        "relatives": [],
    }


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
    unknown = next(value for value in ("000000", "111111", "222222") if value not in (code, expired))
    for invalid in (expired, unknown):
        response = await pair(c, invalid)
        assert response.status_code == 400 and response.json() == reused.json()


@pytest.mark.parametrize("code", ["12345", "1234567", "abcdef", "", "１２３４５６"])
async def test_code_format_validation(client: httpx.AsyncClient, code: str) -> None:
    assert (await pair(client, code)).status_code == 422


@pytest.mark.parametrize("label", ["Телефон\x00 Апа", "я" * 61])
async def test_pair_rejects_invalid_labels(client: httpx.AsyncClient, label: str) -> None:
    resp = await pair(client, "123456", label)
    assert resp.status_code == 422 and resp.json()["code"] == "VALIDATION_ERROR"
    assert label not in resp.text


async def test_pair_rate_limit_runs_before_body_read() -> None:
    async def unread_body() -> AsyncIterator[bytes]:
        pytest.fail("Тело прочитано после отказа по размеру или квоте")
        yield b""

    app = create_app(make_settings())
    headers = {"Content-Type": "application/json", "Origin": "https://es.example.app"}
    async with client_for(app) as c:
        too_large = await c.post(
            PAIR_URL, content=unread_body(), headers={**headers, "Content-Length": str(MAX_JSON_BODY + 1)}
        )
        assert too_large.status_code == 413 and too_large.json()["code"] == "PAYLOAD_TOO_LARGE"

        async def oversized_stream() -> AsyncIterator[bytes]:
            yield b" " * MAX_JSON_BODY
            yield b" "

        assert (await c.post(PAIR_URL, content=oversized_stream(), headers=headers)).status_code == 413
        for _ in range(3):
            assert (await c.post(PAIR_URL, content=b"{", headers=headers)).status_code == 422
        limited = await c.post(
            PAIR_URL, content=unread_body(), headers={**headers, "X-Forwarded-For": "198.51.100.11"}
        )
        assert limited.status_code == 429 and limited.json()["code"] == "RATE_LIMITED"
        assert 0 < int(limited.headers["Retry-After"]) <= 600
        assert "Retry-After" in limited.headers["Access-Control-Expose-Headers"]

    transport = httpx.ASGITransport(app=app, client=("198.51.100.11", 12345))
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as other:
        assert (await other.post(PAIR_URL, content=b"{", headers=headers)).status_code == 422


async def test_pair_rate_limit_5_per_10_minutes(env) -> None:
    c, _ = env
    for _ in range(5):
        assert (await pair(c, "999999")).status_code == 400
    limited = await pair(c, "999999")
    assert limited.status_code == 429 and limited.json()["code"] == "RATE_LIMITED"
    assert int(limited.headers["retry-after"]) > 0


async def test_expired_codes_are_cleaned_before_insert(env, monkeypatch: pytest.MonkeyPatch) -> None:
    c, url = env
    rid = await new_recipient(c)
    monkeypatch.setattr(devices, "_random_code", lambda: "424243")
    await sql(
        url,
        "insert into pairing_codes (recipient_id, code, created_by, expires_at) "
        "values (:r, '424242', :u, :e)",
        r=rid, u=OWNER, e=datetime.now(UTC) - timedelta(minutes=1),
    )  # fmt: skip
    await code_for(c, rid)
    assert await sql(url, "select count(*) from pairing_codes where code = '424242'") == [(0,)]


async def test_active_codes_are_unique_across_recipients(env, monkeypatch: pytest.MonkeyPatch) -> None:
    c, url = env
    issued = iter(["000001", "000001", "000002"])
    monkeypatch.setattr(devices, "_random_code", lambda: next(issued))
    rid_a = await new_recipient(c)
    rid_b = await new_recipient(c, display_name="Ата")
    assert (await code_for(c, rid_a))["code"] == "000001"
    assert (await code_for(c, rid_b))["code"] == "000002"
    assert await sql(url, "select code, recipient_id::text from pairing_codes order by code") == [
        ("000001", rid_a),
        ("000002", rid_b),
    ]


async def test_concurrent_pairing_consumes_the_code_once(env) -> None:
    c, url = env
    rid = await new_recipient(c)
    code = (await code_for(c, rid))["code"]
    responses = await asyncio.gather(pair(c, code, "Апа"), pair(c, code, "Ата"))
    assert sorted(r.status_code for r in responses) == [200, 400]
    accepted = next(r for r in responses if r.status_code == 200)
    rejected = next(r for r in responses if r.status_code == 400)
    assert rejected.json()["code"] == "PAIRING_CODE_INVALID"
    assert await sql(url, "select token_hash from devices where recipient_id = :r", r=rid) == [
        (hash_token(accepted.json()["device_token"]),)
    ]


async def test_failed_device_insert_does_not_consume_code(
    env, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    c, _ = env
    rid = await new_recipient(c)
    token = (await pair(c, (await code_for(c, rid))["code"])).json()["device_token"]
    code = (await code_for(c, rid))["code"]
    label = "Личный телефон Апа"
    with monkeypatch.context() as patch:
        patch.setattr(device, "new_token", lambda: token)
        failed = await pair(c, code, label)
    assert failed.status_code == 500 and failed.json()["code"] == "INTERNAL_SERVER_ERROR"
    assert "INTERNAL_SERVER_ERROR" in caplog.text
    for private in (token, hash_token(token), code, label):
        assert private not in failed.text and private not in caplog.text
    assert (await pair(c, code, label)).status_code == 200


async def test_pair_limits_stored_user_agent(env) -> None:
    c, url = env
    rid = await new_recipient(c)
    code = (await code_for(c, rid))["code"]
    response = await c.post(PAIR_URL, json={"code": code}, headers={"User-Agent": "a" * 512})
    assert response.status_code == 200
    assert await sql(url, "select label, user_agent from devices where recipient_id = :r", r=rid) == [
        (None, "a" * 300)
    ]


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


async def test_concurrent_revocation_only_succeeds_once(env) -> None:
    c, _ = env
    rid = await new_recipient(c)
    token = (await pair(c, (await code_for(c, rid))["code"])).json()["device_token"]
    devices = await c.get(f"/api/recipients/{rid}/devices", headers=auth_header(OWNER))
    device_id = devices.json()[0]["id"]
    path = f"/api/recipients/{rid}/devices/{device_id}"
    responses = await asyncio.gather(*(c.delete(path, headers=auth_header(OWNER)) for _ in range(2)))
    assert sorted(r.status_code for r in responses) == [204, 404]
    h = {"X-Device-Token": token}
    assert (await c.post("/api/device/consent", headers=h)).status_code == 401
    assert (await c.post("/api/device/heartbeat", headers=h, json={})).status_code == 401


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
    assert first[0][0] is not None
    duplicates = await asyncio.gather(*(c.post("/api/device/consent", headers=h) for _ in range(2)))
    assert [r.status_code for r in duplicates] == [204, 204]
    assert await sql(url, "select device_consent_at from care_recipients where id = :r", r=rid) == first
    assert (await c.get("/api/device/me", headers=h)).json()["consent_given"] is True

    before = datetime.now(UTC)
    client_ts = before - timedelta(days=1)
    beat = await c.post("/api/device/heartbeat", headers=h, json={"client_ts": client_ts.isoformat()})
    assert beat.status_code == 200 and beat.json() == {"geofence_state": "unknown"}
    seen = await sql(
        url,
        "select r.last_seen_at, d.last_seen_at from care_recipients r "
        "join devices d on d.recipient_id = r.id where r.id = :r",
        r=rid,
    )
    recipient_seen, device_seen = seen[0]
    assert before <= recipient_seen == device_seen <= datetime.now(UTC)
    assert (await c.post("/api/device/heartbeat", headers=h, json={"lat": 42.8})).status_code == 422
    assert (await c.post("/api/device/heartbeat", json={})).status_code == 401


async def test_delayed_heartbeat_cannot_backdate_last_seen(env, monkeypatch: pytest.MonkeyPatch) -> None:
    c, url = env
    rid = await new_recipient(c)
    token = (await pair(c, (await code_for(c, rid))["code"])).json()["device_token"]
    h = {"X-Device-Token": token}
    now = datetime.now(UTC)
    clock = Mock(wraps=datetime)
    clock.now.side_effect = [now, now - timedelta(seconds=1)]
    monkeypatch.setattr(device, "datetime", clock)
    for _ in range(2):
        assert (await c.post("/api/device/heartbeat", headers=h, json={})).status_code == 200
    assert await sql(
        url,
        "select r.last_seen_at, d.last_seen_at from care_recipients r "
        "join devices d on d.recipient_id = r.id where r.id = :r",
        r=rid,
    ) == [(now, now)]


async def test_checked_in_today(env, monkeypatch: pytest.MonkeyPatch) -> None:
    c, url = env
    rid = await new_recipient(c)
    token = (await pair(c, (await code_for(c, rid))["code"])).json()["device_token"]
    now = datetime(2026, 11, 30, 6, tzinfo=UTC)
    clock = Mock(wraps=datetime)
    clock.now.return_value = now
    monkeypatch.setattr(device, "datetime", clock)
    await sql(url, "update care_recipients set last_checkin_at = :stamp where id = :r", stamp=now, r=rid)
    assert (await c.get("/api/device/me", headers={"X-Device-Token": token})).json()[
        "checked_in_today"
    ] is True
    await sql(
        url,
        "update care_recipients set last_checkin_at = :stamp where id = :r",
        stamp=now - timedelta(days=2),
        r=rid,
    )
    assert (await c.get("/api/device/me", headers={"X-Device-Token": token})).json()[
        "checked_in_today"
    ] is False


@pytest.mark.parametrize(
    ("now", "stamp", "expected"),
    [
        ("2026-11-30T04:59:59", "2026-11-29T05:00:00", True),
        ("2026-11-30T05:00:00", "2026-11-29T05:00:00", False),
        ("2026-11-30T05:00:00", "2026-11-30T05:00:00", True),
        ("2026-11-30T05:00:00", "2026-11-30T05:00:01", False),
    ],
)
def test_checked_in_today_rolls_over_at_5_local_time(now: str, stamp: str, expected: bool) -> None:
    tz = ZoneInfo("Asia/Bishkek")
    now_utc = datetime.fromisoformat(now).replace(tzinfo=tz).astimezone(UTC)
    last_checkin_at = datetime.fromisoformat(stamp).replace(tzinfo=tz).astimezone(UTC)
    recipient = CareRecipient(timezone=tz.key, last_checkin_at=last_checkin_at)
    assert device._checked_in_today(recipient, now_utc) is expected
