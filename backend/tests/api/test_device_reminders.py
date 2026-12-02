"""Задача 4.4: напоминания на телефоне пожилого и демо-кнопки (ТЗ 8.7.4, 10.1, 10.6)."""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import httpx
import pytest

from app.api import device_reminders
from app.main import create_app
from tests.api.conftest import client_for
from tests.api.test_recipients import FakeStorage, add_member, sql
from tests.api.test_sessions import device_for
from tests.api.test_telegram import FakeTelegram
from tests.auth import auth_header, verifier
from tests.conftest import make_settings

OWNER = uuid.uuid4()
MEMBER = uuid.uuid4()
STRANGER = uuid.uuid4()
CRON = "cron-secret"
TZ = ZoneInfo("Asia/Bishkek")


class Env:
    def __init__(self, c: httpx.AsyncClient, url: str, rid: str, h: dict[str, str], telegram: FakeTelegram):
        self.c, self.url, self.rid, self.h, self.telegram = c, url, rid, h, telegram

    async def reminder(
        self, kind: str = "medication", title: str = "Утренние таблетки", **cols: object
    ) -> str:
        names = ", ".join(cols)
        values = ", ".join(f":{k}" for k in cols)
        rows = await sql(
            self.url,
            "insert into reminders (recipient_id, kind, title, times, created_by"
            + (f", {names}" if cols else "")
            + ") values (:r, :k, :t, array['08:00'], :u"
            + (f", {values}" if cols else "")
            + ") returning id",
            r=self.rid,
            k=kind,
            t=title,
            u=OWNER,
            **cols,
        )
        return str(rows[0][0])

    async def event(
        self, reminder: str, at: datetime, status: str = "pending", rid: str | None = None
    ) -> str:
        rows = await sql(
            self.url,
            "insert into reminder_events (reminder_id, recipient_id, scheduled_for, status) "
            "values (:m, :r, :t, :s) returning id",
            m=reminder,
            r=rid or self.rid,
            t=at,
            s=status,
        )
        return str(rows[0][0])

    async def row(self, event: str) -> tuple:
        rows = await sql(
            self.url,
            "select status, confirmed_at, confirmed_by, snoozed_until, escalated_at "
            "from reminder_events where id = :e",
            e=event,
        )
        return tuple(rows[0])


async def make_env(clean_db: str, **settings: object) -> AsyncIterator[Env]:
    app = create_app(make_settings(DATABASE_URL=clean_db, CRON_SECRET=CRON, **settings))
    app.state.token_verifier = verifier()
    storage = FakeStorage()
    storage.objects["recipients/x/photo.jpg"] = (b"jpg", "image/jpeg")
    app.state.storage = storage
    telegram = FakeTelegram()
    app.state.telegram = telegram
    async with app.router.lifespan_context(app), client_for(app) as c:
        rid, h = await device_for(c, OWNER)
        await add_member(clean_db, rid, MEMBER)
        yield Env(c, clean_db, rid, h, telegram)


@pytest.fixture
async def env(clean_db: str) -> AsyncIterator[Env]:
    async for e in make_env(clean_db):
        yield e


@pytest.fixture
async def demo(clean_db: str) -> AsyncIterator[Env]:
    async for e in make_env(clean_db, DEMO_MODE=True):
        yield e


def midnight() -> datetime:
    return datetime.combine(datetime.now(TZ).date(), datetime.min.time(), TZ)


async def test_today_lists_local_day_of_own_recipient(env: Env) -> None:
    pills = await env.reminder(dose_note="1 белая", photo_path="recipients/x/photo.jpg")
    water = await env.reminder("water", "Вода", requires_confirmation=False)
    late = await env.event(pills, midnight() + timedelta(hours=20))
    early = await env.event(water, midnight() + timedelta(minutes=1), "confirmed")
    await env.event(pills, midnight() - timedelta(minutes=1))  # вчера по местному времени
    await env.event(pills, midnight() + timedelta(days=1))  # завтра
    other, _ = await device_for(env.c, STRANGER)
    await env.event(pills, midnight() + timedelta(hours=9), rid=other)

    resp = await env.c.get("/api/device/today", headers=env.h)
    assert resp.status_code == 200 and resp.headers["cache-control"] == "no-store"
    body = resp.json()
    assert abs(datetime.fromisoformat(body["server_time"]) - datetime.now(UTC)) < timedelta(seconds=5)
    assert [e["id"] for e in body["events"]] == [early, late]
    first, second = body["events"]
    assert (
        first["kind"] == "water"
        and first["requires_confirmation"] is False
        and first["status"] == "confirmed"
    )
    assert second["title"] == "Утренние таблетки" and second["dose_note"] == "1 белая"
    assert second["photo_url"] == "https://storage.test/recipients/x/photo.jpg?token=t"
    assert second["voice_url"] is None
    assert (await env.c.get("/api/device/today")).status_code == 401


async def test_confirm_keeps_client_time_and_is_idempotent(env: Env) -> None:
    pills = await env.reminder()
    now = datetime.now(UTC)
    event = await env.event(pills, now - timedelta(minutes=20), "notified")
    pressed = now - timedelta(minutes=3)
    resp = await env.c.post(
        f"/api/device/reminder-events/{event}/confirm", headers=env.h, json={"client_ts": pressed.isoformat()}
    )
    assert resp.status_code == 200 and resp.json()["status"] == "confirmed"
    status, confirmed_at, by, snoozed, _ = await env.row(event)
    assert (status, by, snoozed) == ("confirmed", "elder", None)
    assert abs(confirmed_at - pressed) < timedelta(milliseconds=1)
    # Повтор (outbox мог отправить дважды) ничего не меняет.
    again = await env.c.post(f"/api/device/reminder-events/{event}/confirm", headers=env.h, json={})
    assert again.status_code == 200 and (await env.row(event))[1] == confirmed_at


async def test_confirm_ignores_implausible_client_time(env: Env) -> None:
    pills = await env.reminder()
    now = datetime.now(UTC)
    for i, client_ts in enumerate((now + timedelta(hours=1), now - timedelta(days=3))):
        event = await env.event(pills, now - timedelta(minutes=5 + i))
        resp = await env.c.post(
            f"/api/device/reminder-events/{event}/confirm",
            headers=env.h,
            json={"client_ts": client_ts.isoformat()},
        )
        assert resp.status_code == 200
        assert abs((await env.row(event))[1] - datetime.now(UTC)) < timedelta(seconds=5)
    naive = await env.c.post(
        f"/api/device/reminder-events/{event}/confirm",
        headers=env.h,
        json={"client_ts": "2026-12-02T10:00:00"},
    )
    assert naive.status_code == 422


async def test_confirm_rules(env: Env) -> None:
    pills = await env.reminder()
    now = datetime.now(UTC)
    future = await env.event(pills, now + timedelta(hours=2))
    resp = await env.c.post(f"/api/device/reminder-events/{future}/confirm", headers=env.h, json={})
    assert resp.status_code == 409 and resp.json()["code"] == "EVENT_NOT_DUE"
    # После эскалации отметка всё равно принимается — семья увидит «с опозданием».
    missed = await env.event(pills, now - timedelta(hours=1), "missed")
    await sql(env.url, "update reminder_events set escalated_at = now() where id = :e", e=missed)
    assert (
        await env.c.post(f"/api/device/reminder-events/{missed}/confirm", headers=env.h, json={})
    ).status_code == 200
    status, *_, escalated = await env.row(missed)
    assert status == "confirmed" and escalated is not None
    other, other_h = await device_for(env.c, STRANGER)
    foreign = await env.event(pills, now, rid=other)
    assert (
        await env.c.post(f"/api/device/reminder-events/{foreign}/confirm", headers=env.h, json={})
    ).status_code == 404
    assert (
        await env.c.post(f"/api/device/reminder-events/{missed}/confirm", headers=other_h, json={})
    ).status_code == 404
    assert (
        await env.c.post(f"/api/device/reminder-events/{foreign}/confirm", headers=other_h, json={})
    ).status_code == 404


async def test_snooze_does_not_delay_escalation(env: Env) -> None:
    pills = await env.reminder()  # эскалация через 30 мин
    now = datetime.now(UTC)
    event = await env.event(pills, now - timedelta(minutes=31), "notified")
    resp = await env.c.post(
        f"/api/device/reminder-events/{event}/snooze", headers=env.h, json={"minutes": 10}
    )
    assert resp.status_code == 200
    snoozed = datetime.fromisoformat(resp.json()["snoozed_until"])
    assert timedelta(minutes=9) < snoozed - now <= timedelta(minutes=10, seconds=5)
    tick = await env.c.post("/api/internal/tick", headers={"X-Cron-Secret": CRON})
    assert tick.status_code == 200 and tick.json()["missed"] == 1
    assert (await env.row(event))[0] == "missed"
    closed = await env.c.post(f"/api/device/reminder-events/{event}/snooze", headers=env.h, json={})
    assert closed.status_code == 409 and closed.json()["code"] == "EVENT_CLOSED"
    fresh = await env.event(pills, now)
    for minutes in (1, 120):
        bad = await env.c.post(
            f"/api/device/reminder-events/{fresh}/snooze", headers=env.h, json={"minutes": minutes}
        )
        assert bad.status_code == 422


async def test_demo_endpoints_hidden_without_demo_mode(env: Env) -> None:
    for path in ("/api/dev/reminder-now", "/api/dev/missed-now"):
        assert (await env.c.post(path, headers=env.h)).status_code == 404
        assert (await env.c.post(path, json={"recipient_id": "not-a-uuid"})).status_code == 404


async def test_reminder_now_by_device_and_family(demo: Env) -> None:
    resp = await demo.c.post("/api/dev/reminder-now", headers=demo.h)
    assert resp.status_code == 201
    event = resp.json()["event_id"]
    status, *_ = await demo.row(event)
    assert status == "notified"
    reminders = await sql(demo.url, "select kind, title, active from reminders")
    assert [tuple(r) for r in reminders] == [("medication", "Демо эскертме", False)]
    today = (await demo.c.get("/api/device/today", headers=demo.h)).json()["events"]
    assert [e["id"] for e in today] == [event] and today[0]["title"] == "Демо эскертме"

    pills = await demo.reminder(title="Эналаприл")
    by_family = await demo.c.post(
        "/api/dev/reminder-now", headers=auth_header(MEMBER), json={"recipient_id": demo.rid}
    )
    assert by_family.status_code == 201
    rows = await sql(
        demo.url, "select reminder_id from reminder_events where id = :e", e=by_family.json()["event_id"]
    )
    assert str(rows[0][0]) == pills  # первое активное напоминание о лекарстве
    stranger = await demo.c.post(
        "/api/dev/reminder-now", headers=auth_header(STRANGER), json={"recipient_id": demo.rid}
    )
    assert stranger.status_code == 404
    assert (
        await demo.c.post("/api/dev/reminder-now", headers=auth_header(MEMBER), json={})
    ).status_code == 422
    assert (await demo.c.post("/api/dev/reminder-now")).status_code == 401


async def test_missed_now_sends_telegram(demo: Env) -> None:
    await sql(demo.url, "insert into telegram_links (user_id, chat_id) values (:u, 77)", u=OWNER)
    await demo.reminder(title="Эналаприл")
    resp = await demo.c.post("/api/dev/missed-now", headers=demo.h)
    assert resp.status_code == 201
    status, *_, escalated = await demo.row(resp.json()["event_id"])
    assert status == "missed" and escalated is not None
    alerts = await sql(demo.url, "select kind, payload->>'title', telegram_sent_at is not null from alerts")
    assert [tuple(a) for a in alerts] == [("missed_reminder", "Эналаприл", True)]
    assert len(demo.telegram.texts(77)) == 1 and "«Эналаприл»" in demo.telegram.texts(77)[0]


async def test_pending_snooze_defers_first_notification_but_keeps_schedule(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    pills = await env.reminder()
    now = datetime.now(UTC)
    monkeypatch.setattr(device_reminders, "utcnow", lambda: now)
    scheduled = now - timedelta(seconds=1)
    event = await env.event(pills, scheduled)
    assert (
        await env.c.post(f"/api/device/reminder-events/{event}/snooze", headers=env.h, json={"minutes": 5})
    ).status_code == 200
    tick = await env.c.post("/api/internal/tick", headers={"X-Cron-Secret": CRON})
    assert tick.status_code == 200
    assert (await env.row(event))[0] == "pending"
    assert await sql(env.url, "select scheduled_for from reminder_events where id = :e", e=event) == [
        (scheduled,)
    ]
    await sql(
        env.url,
        "update reminder_events set snoozed_until = now() - interval '1 minute' where id = :e",
        e=event,
    )
    assert (await env.c.post("/api/internal/tick", headers={"X-Cron-Secret": CRON})).status_code == 200
    assert (await env.row(event))[0:4] == ("notified", None, None, None)


async def test_demo_http_gate_without_database() -> None:
    for enabled in (False, True):
        app = create_app(make_settings(DEMO_MODE=enabled))
        async with app.router.lifespan_context(app), client_for(app) as client:
            for path in ("/api/dev/reminder-now", "/api/dev/missed-now"):
                assert (path in app.openapi()["paths"]) is enabled
                assert (await client.post(path)).status_code == (401 if enabled else 404)
