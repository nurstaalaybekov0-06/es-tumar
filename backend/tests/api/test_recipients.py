"""Задача 2.2: подопечные — создание, список, профиль, настройки, удаление (ТЗ 6.1, 10.3, 4.2)."""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import date

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.config import database_connect_args
from app.main import create_app
from tests.api.conftest import client_for
from tests.auth import auth_header, verifier
from tests.conftest import make_settings

OWNER = uuid.uuid4()
MEMBER = uuid.uuid4()
STRANGER = uuid.uuid4()

WIZARD = {
    "display_name": "Апа",
    "full_name": "Бурул Асанова",
    "birth_year": 1952,
    "locale": "ky",
    "grammatical_gender": "f",
    "education_years": 10,
    "reads_writes": True,
    "wears_glasses": True,
    "hearing_aid": False,
    "support_level": "independent",
    "relation": "сын",
    "consent": True,
}


class FakeStorage:
    def __init__(self, fail: bool = False) -> None:
        self.deleted: list[str] = []
        self.fail = fail

    async def delete_prefix(self, prefix: str) -> int:
        if self.fail:
            raise RuntimeError("storage down")
        self.deleted.append(prefix)
        return 3


async def sql(url: str, query: str, **params: object) -> list:
    engine = create_async_engine(url, connect_args=database_connect_args(url))
    async with engine.begin() as conn:
        result = await conn.execute(text(query), params)
        rows = result.fetchall() if result.returns_rows else []
    await engine.dispose()
    return rows


@pytest.fixture
async def env(clean_db: str) -> AsyncIterator[tuple[httpx.AsyncClient, FakeStorage, str]]:
    app = create_app(make_settings(DATABASE_URL=clean_db))
    app.state.token_verifier = verifier()
    storage = FakeStorage()
    app.state.storage = storage
    async with app.router.lifespan_context(app), client_for(app) as c:
        yield c, storage, clean_db


async def create(c: httpx.AsyncClient, user: uuid.UUID = OWNER, **over: object) -> dict:
    resp = await c.post("/api/recipients", headers=auth_header(user), json={**WIZARD, **over})
    assert resp.status_code == 201, resp.text
    return resp.json()


async def add_member(url: str, rid: str, user: uuid.UUID) -> None:
    await sql(
        url,
        "insert into care_circle_members (recipient_id, user_id, role) values (:r, :u, 'member')",
        r=rid,
        u=user,
    )


async def test_create_makes_owner_and_stores_wizard_fields(env) -> None:
    c, _, url = env
    body = await create(c)
    assert body["role"] == "owner"
    assert body["display_name"] == "Апа" and body["education_years"] == 10 and body["wears_glasses"] is True
    assert body["timezone"] == "Asia/Bishkek" and body["signal_level"] == "watch"
    rows = await sql(
        url, "select user_id, role, relation from care_circle_members where recipient_id = :r", r=body["id"]
    )
    assert [(str(u), role, rel) for u, role, rel in rows] == [(str(OWNER), "owner", "сын")]
    consent = await sql(
        url, "select consent_by, consent_at is not null from care_recipients where id = :r", r=body["id"]
    )
    assert consent == [(OWNER, True)]


@pytest.mark.parametrize(
    "over",
    [
        {"consent": False},
        {"consent": None},
        {"display_name": ""},
        {"birth_year": 1850},
        {"education_years": 31},
        {"locale": "en"},
        {"support_level": "alone"},
        {"unknown": 1},
    ],
)
async def test_create_validation(env, over: dict) -> None:
    c, _, _ = env
    body = {**WIZARD, **over}
    if over.get("consent") is None and "consent" in over:
        body.pop("consent")
    resp = await c.post("/api/recipients", headers=auth_header(OWNER), json=body)
    assert resp.status_code == 422


async def test_list_shows_only_own_circles_with_status(env) -> None:
    c, _, url = env
    mine = await create(c)
    await create(c, user=STRANGER, display_name="Ата")
    await sql(url, "insert into index_snapshots "
                   "(recipient_id, day, value, domains, metrics_used, baseline_ready) "
                   "values (:r, :d1, 92, '{}', '{}', true), (:r, :d2, 84, '{}', '{}', true)",
              r=mine["id"], d1=date(2026, 11, 1), d2=date(2026, 11, 2))  # fmt: skip
    await sql(url, "insert into alerts (recipient_id, kind, severity) values (:r, 'sos', 'critical'), "
                   "(:r, 'decline', 'warning'), (:r, 'geofence_return', 'info')", r=mine["id"])  # fmt: skip
    await sql(url, "insert into alerts (recipient_id, kind, severity, acknowledged_at) "
                   "values (:r, 'fall', 'critical', now())", r=mine["id"])  # fmt: skip
    listed = (await c.get("/api/recipients", headers=auth_header(OWNER))).json()
    assert [r["id"] for r in listed] == [mine["id"]]
    assert listed[0]["index_value"] == 84  # последний снимок
    assert listed[0]["unread_alerts"] == 2  # warning и critical без «Понятно»
    assert (await c.get("/api/recipients", headers=auth_header(MEMBER))).json() == []


async def test_get_member_ok_stranger_404(env) -> None:
    c, _, url = env
    rid = (await create(c))["id"]
    await add_member(url, rid, MEMBER)
    assert (await c.get(f"/api/recipients/{rid}", headers=auth_header(MEMBER))).json()["role"] == "member"
    for path in (f"/api/recipients/{rid}", f"/api/recipients/{uuid.uuid4()}"):
        resp = await c.get(path, headers=auth_header(STRANGER))
        assert resp.status_code == 404 and resp.json()["code"] == "NOT_FOUND"
    assert (
        await c.patch(f"/api/recipients/{rid}", headers=auth_header(STRANGER), json={"locale": "ru"})
    ).status_code == 404
    assert (await c.delete(f"/api/recipients/{rid}", headers=auth_header(STRANGER))).status_code == 404


async def test_patch_settings_and_support_level_timestamp(env) -> None:
    c, _, url = env
    rid = (await create(c))["id"]
    await add_member(url, rid, MEMBER)
    same = await c.patch(
        f"/api/recipients/{rid}", headers=auth_header(MEMBER), json={"support_level": "independent"}
    )
    assert same.json()["support_level_changed_at"] is None  # режим не изменился
    resp = await c.patch(
        f"/api/recipients/{rid}",
        headers=auth_header(MEMBER),
        json={
            "support_level": "supported",
            "education_years": 4,
            "home_address": "Бишкек, ул. Токтогула 1",
            "home_lat": 42.87,
            "home_lng": 74.59,
            "safe_zone_radius_m": 800,
            "safe_zone_enabled": True,
            "checkin_enabled": True,
            "checkin_deadline": "10:30",
            "timezone": "Asia/Bishkek",
            "show_results_to_elder": True,
        },
    )
    body = resp.json()
    assert resp.status_code == 200
    assert body["support_level"] == "supported" and body["support_level_changed_at"] is not None
    assert body["checkin_deadline"] == "10:30:00" and body["safe_zone_radius_m"] == 800
    cleared = await c.patch(
        f"/api/recipients/{rid}", headers=auth_header(OWNER), json={"education_years": None}
    )
    assert cleared.json()["education_years"] is None


@pytest.mark.parametrize(
    "body",
    [
        {"home_lat": 42.8},
        {"home_lat": 95, "home_lng": 74},
        {"timezone": "Mars/Olympus"},
        {"safe_zone_radius_m": 50},
        {"support_level": None},
        {"display_name": None},
        {"checkin_deadline": "25:00"},
        {"consent_by": str(uuid.uuid4())},
    ],
)
async def test_patch_validation(env, body: dict) -> None:
    c, _, _ = env
    rid = (await create(c))["id"]
    resp = await c.patch(f"/api/recipients/{rid}", headers=auth_header(OWNER), json=body)
    assert resp.status_code == 422


async def test_delete_only_owner_removes_files_and_cascades(env) -> None:
    c, storage, url = env
    rid = (await create(c))["id"]
    await add_member(url, rid, MEMBER)
    await sql(url, "insert into alerts (recipient_id, kind, severity) values (:r, 'sos', 'critical')", r=rid)
    member = await c.delete(f"/api/recipients/{rid}", headers=auth_header(MEMBER))
    assert member.status_code == 403 and member.json()["code"] == "OWNER_ONLY"
    assert storage.deleted == []
    owner = await c.delete(f"/api/recipients/{rid}", headers=auth_header(OWNER))
    assert owner.status_code == 204
    assert storage.deleted == [f"recipients/{rid}/"]
    for table in ("care_recipients", "care_circle_members", "alerts"):
        column = "id" if table == "care_recipients" else "recipient_id"
        assert await sql(url, f"select count(*) from {table} where {column} = :r", r=rid) == [(0,)]
    assert (await c.get(f"/api/recipients/{rid}", headers=auth_header(OWNER))).status_code == 404


async def test_delete_keeps_data_if_storage_fails(env) -> None:
    c, storage, url = env
    rid = (await create(c))["id"]
    storage.fail = True
    resp = await c.delete(f"/api/recipients/{rid}", headers=auth_header(OWNER))
    assert resp.status_code == 502 and resp.json()["code"] == "STORAGE_DELETE_FAILED"
    assert await sql(url, "select count(*) from care_recipients where id = :r", r=rid) == [(1,)]
