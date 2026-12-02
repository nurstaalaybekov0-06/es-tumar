"""Задача 5.0: родные — базовый список без фото (ТЗ 8.10.1, 10.3)."""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator

import httpx
import pytest

from app.main import create_app
from app.ratelimit import limiter
from tests.api.conftest import client_for
from tests.api.test_devices import new_recipient
from tests.api.test_recipients import MEMBER, OWNER, STRANGER, FakeStorage, add_member, sql
from tests.api.test_sessions import device_for
from tests.auth import auth_header, verifier
from tests.conftest import make_settings

H = auth_header(OWNER)
NURLAN = {
    "name": "  Нурлан ",
    "relation": "son",
    "phone": "+996 555 000 001",
    "is_emergency": True,
    "note": "Бул сиздин уулуңуз Нурлан",
    "consent_confirmed": True,
}


@pytest.fixture
async def env(clean_db: str) -> AsyncIterator[tuple[httpx.AsyncClient, str, FakeStorage]]:
    limiter.reset()
    app = create_app(make_settings(DATABASE_URL=clean_db))
    app.state.token_verifier = verifier()
    app.state.storage = storage = FakeStorage()
    async with app.router.lifespan_context(app), client_for(app) as c:
        yield c, clean_db, storage


async def create(c: httpx.AsyncClient, rid: str, **over: object) -> httpx.Response:
    return await c.post(f"/api/recipients/{rid}/relatives", headers=H, json={**NURLAN, **over})


async def test_create_list_and_order(env) -> None:
    c, _, _ = env
    rid = await new_recipient(c, OWNER)
    first = await create(c, rid, sort_order=1)
    assert first.status_code == 201, first.text
    body = first.json()
    assert body["name"] == "Нурлан" and body["relation"] == "son" and body["is_emergency"] is True
    assert body["photo_urls"] == [] and body["avatar_url"] is None and body["voice_url"] is None
    second = (
        await create(
            c,
            rid,
            name="Айпери",
            relation="granddaughter",
            is_emergency=False,
            phone="",
            note="  ",
            sort_order=0,
        )
    ).json()
    assert second["phone"] is None and second["note"] is None
    listed = (await c.get(f"/api/recipients/{rid}/relatives", headers=H)).json()
    assert [r["name"] for r in listed] == ["Айпери", "Нурлан"]


@pytest.mark.parametrize(
    "over",
    [
        {"consent_confirmed": False},
        {"consent_confirmed": None},
        {"name": " "},
        {"name": "x" * 81},
        {"relation": "cousin"},
        {"phone": "звоните"},
        {"is_emergency": True, "phone": None},
        {"is_emergency": "yes"},
        {"note": "x" * 301},
        {"sort_order": -1},
        {"extra": 1},
    ],
)
async def test_create_validation(env, over: dict) -> None:
    c, url, _ = env
    rid = await new_recipient(c, OWNER)
    assert (await create(c, rid, **over)).status_code == 422
    assert await sql(url, "select count(*) from relatives") == [(0,)]


async def test_consent_is_required(env) -> None:
    c, _, _ = env
    rid = await new_recipient(c, OWNER)
    body = {k: v for k, v in NURLAN.items() if k != "consent_confirmed"}
    assert (await c.post(f"/api/recipients/{rid}/relatives", headers=H, json=body)).status_code == 422


async def test_patch_rules(env) -> None:
    c, _, _ = env
    rid = await new_recipient(c, OWNER)
    relative = (await create(c, rid)).json()
    path = f"/api/relatives/{relative['id']}"
    changed = await c.patch(path, headers=H, json={"note": "", "relation": "grandson", "sort_order": 3})
    assert changed.status_code == 200, changed.text
    assert changed.json()["note"] is None and changed.json()["relation"] == "grandson"
    # Экстренному нельзя стереть телефон; сняв «экстренный» — можно.
    no_phone = await c.patch(path, headers=H, json={"phone": None})
    assert no_phone.status_code == 422 and no_phone.json()["code"] == "PHONE_REQUIRED"
    ok = await c.patch(path, headers=H, json={"phone": None, "is_emergency": False})
    assert ok.status_code == 200 and ok.json()["phone"] is None
    again = await c.patch(path, headers=H, json={"is_emergency": True})
    assert again.status_code == 422
    for bad in ({"name": None}, {"relation": None}, {"consent_confirmed": False}, {"is_emergency": None}):
        assert (await c.patch(path, headers=H, json=bad)).status_code == 422


async def test_circle_members_only(env) -> None:
    c, url, _ = env
    rid = await new_recipient(c, OWNER)
    await add_member(url, rid, MEMBER)
    relative = (
        await c.post(f"/api/recipients/{rid}/relatives", headers=auth_header(MEMBER), json=NURLAN)
    ).json()
    stranger = auth_header(STRANGER)
    assert (await c.get(f"/api/recipients/{rid}/relatives", headers=stranger)).status_code == 404
    assert (
        await c.post(f"/api/recipients/{rid}/relatives", headers=stranger, json=NURLAN)
    ).status_code == 404
    assert (
        await c.patch(f"/api/relatives/{relative['id']}", headers=stranger, json={"name": "X"})
    ).status_code == 404
    assert (await c.delete(f"/api/relatives/{relative['id']}", headers=stranger)).status_code == 404
    assert (await c.delete(f"/api/relatives/{uuid.uuid4()}", headers=H)).status_code == 404


async def test_delete_removes_files_and_storage_failure_keeps_row(env) -> None:
    c, url, storage = env
    rid = await new_recipient(c, OWNER)
    relative = (await create(c, rid)).json()
    photo = f"recipients/{rid}/relatives/{relative['id']}/a.jpg"
    storage.objects[photo] = (b"jpeg", "image/jpeg")
    await sql(url, "update relatives set photo_paths = array[:p] where id = :i", p=photo, i=relative["id"])
    listed = (await c.get(f"/api/recipients/{rid}/relatives", headers=H)).json()
    assert listed[0]["photo_urls"] == [f"https://storage.test/{photo}?token=t"]

    storage.fail = True
    failed = await c.delete(f"/api/relatives/{relative['id']}", headers=H)
    assert failed.status_code == 503
    assert await sql(url, "select count(*) from relatives") == [(1,)]
    storage.fail = False
    assert (await c.delete(f"/api/relatives/{relative['id']}", headers=H)).status_code == 204
    assert storage.objects == {} and await sql(url, "select count(*) from relatives") == [(0,)]


async def test_device_me_lists_relatives_emergency_first(env) -> None:
    c, _, _ = env
    rid, device = await device_for(c, OWNER)
    aiperi = await create(c, rid, name="Айпери", relation="granddaughter", is_emergency=False, sort_order=0)
    nurlan = await create(c, rid, sort_order=5)
    other_rid, _ = await device_for(c, OWNER)
    await create(c, other_rid, name="Чужой")

    me = await c.get("/api/device/me", headers=device)
    assert me.status_code == 200, me.text
    relatives = me.json()["relatives"]
    assert [r["id"] for r in relatives] == [nurlan.json()["id"], aiperi.json()["id"]]
    assert relatives[0] == {
        "id": nurlan.json()["id"],
        "name": "Нурлан",
        "relation": "son",
        "phone": "+996 555 000 001",
        "is_emergency": True,
        "note": "Бул сиздин уулуңуз Нурлан",
        "avatar_url": None,
        "voice_url": None,
    }
