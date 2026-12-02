"""Задача 5.6: утренняя отметка, чек-листы и история событий на «Безопасности».

ТЗ 6.1 (`/family/:rid/safety`), 8.19, 8.25, 8.26, 10.3, 10.4, 10.6.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import pytest

from tests.api.test_location import MEMBER, OWNER, STRANGER, Env, make_env
from tests.api.test_recipients import WIZARD, sql
from tests.auth import auth_header

H = auth_header(OWNER)
LAST_CHECKIN = "select last_checkin_at from care_recipients where id = :r"


@pytest.fixture
async def env(clean_db: str) -> AsyncIterator[Env]:
    async for e in make_env(clean_db):
        yield e


async def checklists(e: Env, body: object, user=OWNER, rid: str | None = None):
    return await e.c.patch(f"/api/recipients/{rid or e.rid}/checklists", headers=auth_header(user), json=body)


async def test_checklists_merge_marks_and_show_in_profile(env: Env) -> None:
    resp = await checklists(env, {"os_setup": {"location": True, "sos": True}})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"home_checklist": {}, "os_setup": {"location": True, "sos": True}}

    # Второй родственник отмечает своё — прежние отметки остаются, переданные меняются.
    resp = await checklists(
        env, {"os_setup": {"sos": False, "medical": True}, "home_checklist": {"gas": True}}, MEMBER
    )
    assert resp.json() == {
        "home_checklist": {"gas": True},
        "os_setup": {"location": True, "sos": False, "medical": True},
    }
    profile = (await env.c.get(f"/api/recipients/{env.rid}", headers=H)).json()
    assert profile["os_setup"] == {"location": True, "sos": False, "medical": True}
    assert profile["home_checklist"] == {"gas": True}


async def test_checklists_ignore_unknown_stored_keys(env: Env) -> None:
    await sql(
        env.url,
        """update care_recipients set os_setup = '{"old": true, "font": "yes", "sos": true}' where id = :r""",
        r=env.rid,
    )
    assert (await env.c.get(f"/api/recipients/{env.rid}", headers=H)).json()["os_setup"] == {"sos": True}
    resp = await checklists(env, {"os_setup": {"font": True}})
    assert resp.json()["os_setup"] == {"sos": True, "font": True}
    stored = (await sql(env.url, "select os_setup from care_recipients where id = :r", r=env.rid))[0][0]
    assert stored == {"sos": True, "font": True}


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"os_setup": {"unknown": True}},
        {"home_checklist": {"gas": "yes"}},
        {"os_setup": {"sos": 1}},
        {"os_setup": {"sos": True}, "extra": 1},
        {"os_setup": None},
    ],
)
async def test_checklists_validation(env: Env, body: object) -> None:
    assert (await checklists(env, body)).status_code == 422


async def test_checklists_foreign_recipient_is_404(env: Env) -> None:
    assert (await checklists(env, {"os_setup": {"sos": True}}, STRANGER)).status_code == 404
    missing = "00000000-0000-4000-8000-000000000000"
    assert (await checklists(env, {"os_setup": {"sos": True}}, rid=missing)).status_code == 404


async def test_checkin_default_off_only_in_supervised(env: Env) -> None:
    for level, enabled in (("independent", True), ("supported", True), ("supervised", False)):
        resp = await env.c.post("/api/recipients", headers=H, json={**WIZARD, "support_level": level})
        assert resp.status_code == 201, resp.text
        assert resp.json()["checkin_enabled"] is enabled, level


async def test_checkin_marks_today_and_counts_as_activity(env: Env) -> None:
    me = (await env.c.get("/api/device/me", headers=env.device)).json()
    assert me["checked_in_today"] is False

    before = datetime.now(UTC)
    resp = await env.c.post("/api/device/checkin", headers=env.device, json={})
    assert resp.status_code == 204
    me = (await env.c.get("/api/device/me", headers=env.device)).json()
    assert me["checked_in_today"] is True
    last_checkin, last_seen = (
        await sql(
            env.url, "select last_checkin_at, last_seen_at from care_recipients where id = :r", r=env.rid
        )
    )[0]
    assert last_checkin >= before and last_seen >= before
    overview = (await env.c.get(f"/api/recipients/{env.rid}/overview", headers=H)).json()
    assert overview["recipient"]["checked_in_today"] is True


async def test_checkin_from_outbox_keeps_tap_time(env: Env) -> None:
    tapped = datetime.now(UTC) - timedelta(minutes=40)
    resp = await env.c.post("/api/device/checkin", headers=env.device, json={"client_ts": tapped.isoformat()})
    assert resp.status_code == 204
    stored = (await sql(env.url, "select last_checkin_at from care_recipients where id = :r", r=env.rid))[0][
        0
    ]
    assert abs(stored - tapped) < timedelta(seconds=1)

    # Повтор старого нажатия не отодвигает более позднюю отметку назад.
    await env.c.post("/api/device/checkin", headers=env.device, json={})
    latest = (await sql(env.url, "select last_checkin_at from care_recipients where id = :r", r=env.rid))[0][
        0
    ]
    await env.c.post("/api/device/checkin", headers=env.device, json={"client_ts": tapped.isoformat()})
    again = (await sql(env.url, LAST_CHECKIN, r=env.rid))[0][0]
    assert again == latest > stored


@pytest.mark.parametrize("shift", [timedelta(days=3), timedelta(minutes=-10)])
async def test_checkin_implausible_client_time_uses_server_time(env: Env, shift: timedelta) -> None:
    before = datetime.now(UTC)
    body = {"client_ts": (before - shift).isoformat()}
    assert (await env.c.post("/api/device/checkin", headers=env.device, json=body)).status_code == 204
    stored = (await sql(env.url, "select last_checkin_at from care_recipients where id = :r", r=env.rid))[0][
        0
    ]
    assert stored >= before


async def test_checkin_needs_device_token(env: Env) -> None:
    assert (await env.c.post("/api/device/checkin", json={})).status_code == 401
    bad = {"X-Device-Token": "x" * 43}
    assert (await env.c.post("/api/device/checkin", headers=bad, json={})).status_code == 401
    naive = {"client_ts": "2026-12-01T08:00:00"}
    assert (await env.c.post("/api/device/checkin", headers=env.device, json=naive)).status_code == 422


async def test_alert_history_by_several_kinds(env: Env) -> None:
    await env.c.post(
        "/api/device/sos",
        headers=env.device,
        json={"kind": "sos", "client_ts": datetime.now(UTC).isoformat()},
    )
    for kind, severity in (("missed_reminder", "warning"), ("checkin_missed", "warning")):
        await sql(
            env.url,
            "insert into alerts (recipient_id, kind, severity) values (:r, :k, :s)",
            r=env.rid,
            k=kind,
            s=severity,
        )
    resp = await env.c.get(
        f"/api/recipients/{env.rid}/alerts", headers=H, params=[("kind", "sos"), ("kind", "checkin_missed")]
    )
    assert resp.status_code == 200, resp.text
    assert sorted(a["kind"] for a in resp.json()["items"]) == ["checkin_missed", "sos"]
    single = await env.c.get(
        f"/api/recipients/{env.rid}/alerts", headers=H, params={"kind": "missed_reminder"}
    )
    assert [a["kind"] for a in single.json()["items"]] == ["missed_reminder"]
    everything = await env.c.get(f"/api/recipients/{env.rid}/alerts", headers=H)
    assert len(everything.json()["items"]) == 3
    bad = await env.c.get(f"/api/recipients/{env.rid}/alerts", headers=H, params={"kind": "nope"})
    assert bad.status_code == 422
