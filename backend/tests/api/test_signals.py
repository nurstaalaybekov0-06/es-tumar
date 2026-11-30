"""Задача 3.5: сигналы, R4 по дневнику, окно острого состояния, Telegram (ТЗ 8.24, 15.2 «Сигналы»)."""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import httpx
import pytest

from app.api.family import observations as observations_api
from app.api.family import recipients as recipients_api
from app.api.family import signals as signals_api
from app.main import create_app
from app.ratelimit import limiter
from tests.api.conftest import client_for
from tests.api.test_observations import iq
from tests.api.test_recipients import FakeStorage, add_member, sql
from tests.api.test_sessions import device_for
from tests.auth import auth_header, verifier
from tests.conftest import make_settings

OWNER = uuid.uuid4()
MEMBER = uuid.uuid4()
STRANGER = uuid.uuid4()
CHATS = {OWNER: 1001, MEMBER: 1002}
DAILY_SESSION = (
    "insert into sessions (recipient_id, kind, started_at, support_level, context) "
    "values (:r, 'daily', :t, 'independent', '{}') returning id"
)


class FakeTelegram:
    def __init__(self) -> None:
        self.sent: list[tuple[int, str]] = []
        self.fail_chats: set[int] = set()

    async def send_message(self, chat_id: int, text: str) -> None:
        if chat_id in self.fail_chats:
            raise RuntimeError("network down")
        self.sent.append((chat_id, text))


@pytest.fixture
async def env(clean_db: str) -> AsyncIterator[tuple[httpx.AsyncClient, str, str, dict, FakeTelegram]]:
    limiter.reset()
    app = create_app(make_settings(DATABASE_URL=clean_db))
    app.state.token_verifier = verifier()
    app.state.storage = FakeStorage()
    telegram = FakeTelegram()
    app.state.telegram = telegram
    async with app.router.lifespan_context(app), client_for(app) as c:
        rid, device = await device_for(c, OWNER)
        await add_member(clean_db, rid, MEMBER)
        for user, name, locale in ((OWNER, "Айгуль", "ru"), (MEMBER, "Бакыт", "ky")):
            await sql(
                clean_db,
                "insert into profiles (id, full_name, locale) values (:u, :n, :l)",
                u=user,
                n=name,
                l=locale,
            )
            await sql(
                clean_db,
                "insert into telegram_links (user_id, chat_id) values (:u, :c)",
                u=user,
                c=CHATS[user],
            )
        yield c, clean_db, rid, device, telegram


async def note(c: httpx.AsyncClient, rid: str, kind: str, user: uuid.UUID = OWNER, **body: object) -> dict:
    resp = await c.post(
        f"/api/recipients/{rid}/journal", headers=auth_header(user), json={"kind": kind, **body}
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


async def signals(c: httpx.AsyncClient, rid: str, lang: str = "ru") -> dict:
    resp = await c.get(f"/api/recipients/{rid}/signals?lang={lang}", headers=auth_header(MEMBER))
    assert resp.status_code == 200, resp.text
    return resp.json()


async def test_new_recipient_is_watch(env) -> None:
    c, _, rid, _, telegram = env
    out = await signals(c, rid)
    assert out["level"] == "watch" and out["title"] == "Наблюдаем"
    assert [(s["key"], s["status"]) for s in out["sources"]] == [
        ("tests", "ok"),
        ("observations", "ok"),
        ("daily_life", "ok"),
        ("mood", "ok"),
    ]
    assert out["acute_since"] is None and telegram.sent == []


async def test_supervised_shows_dash_for_tests(env) -> None:
    c, url, rid, _, _ = env
    await sql(
        url, "insert into alerts (recipient_id, kind, severity) values (:r, 'decline', 'warning')", r=rid
    )
    patch = await c.patch(
        f"/api/recipients/{rid}", headers=auth_header(OWNER), json={"support_level": "supervised"}
    )
    assert patch.status_code == 200
    tests = (await signals(c, rid))["sources"][0]  # пересчёт сразу после смены режима
    assert tests == {"key": "tests", "status": "na", "title": "Тесты", "reasons": []}


async def test_level_up_sends_one_message_level_down_none(env) -> None:
    c, url, rid, _, telegram = env
    entry = await note(c, rid, "got_lost")
    out = await signals(c, rid)
    assert out["level"] == "discuss"
    assert out["sources"][1]["reasons"][0]["text"] == "Дневник: трудности с поиском дороги"
    assert sorted(chat for chat, _ in telegram.sent) == [1001, 1002]  # по одному сообщению каждому
    ru = dict(telegram.sent)[1001]
    assert ru.startswith("🔔 Апа: Обсудите с врачом.") and "трудности с поиском дороги" in ru
    assert dict(telegram.sent)[1002].startswith("🔔 Апа: Дарыгер менен талкуулаңыз.")

    telegram.sent.clear()
    await note(c, rid, "got_lost", MEMBER)  # тот же уровень — без сообщений
    assert telegram.sent == []
    assert (await c.delete(f"/api/journal/{entry['id']}", headers=auth_header(OWNER))).status_code == 204
    assert (await signals(c, rid))["level"] == "discuss"
    await sql(url, "delete from journal_entries")
    await note(c, rid, "other")  # понижение до «Наблюдаем» — без сообщений
    assert (await signals(c, rid))["level"] == "watch" and telegram.sent == []


async def test_concurrent_recalculations_notify_once(env) -> None:
    c, url, rid, _, telegram = env
    await asyncio.wait_for(
        asyncio.gather(*(note(c, rid, "unusual_behavior", user) for user in (OWNER, MEMBER, OWNER, MEMBER))),
        timeout=10,
    )
    assert (await signals(c, rid))["level"] == "visit"
    assert await sql(url, "select kind from alerts") == [("observation_flag",)]
    assert [chat for chat, _ in telegram.sent] == [1001, 1002]


async def test_visit_from_observations_creates_observation_flag(env) -> None:
    c, url, rid, _, telegram = env
    resp = await c.post(
        f"/api/recipients/{rid}/questionnaires", headers=auth_header(OWNER), json=iq([3] * 8 + [4] * 8)
    )
    assert resp.status_code == 201
    out = await signals(c, rid)
    assert out["level"] == "visit"
    reason = out["sources"][1]["reasons"][0]
    assert reason["code"] == "iqcode_threshold" and reason["strong"] is True
    assert reason["text"] == "Опросник для родственника: заметные изменения (3,5)"
    alerts = await sql(url, "select kind, severity, telegram_sent_at is not null from alerts")
    assert alerts == [("observation_flag", "warning", True)]
    assert len(telegram.sent) == 2
    assert dict(telegram.sent)[1001].startswith("📋 Апа: по наблюдениям семьи заметны изменения (опросник")


async def test_r4_suppresses_second_notification_for_an_observation_flag(env) -> None:
    c, url, rid, _, telegram = env
    await note(c, rid, "got_lost")
    telegram.sent.clear()
    await sql(
        url, "insert into alerts (recipient_id, kind, severity) values (:r, 'decline', 'warning')", r=rid
    )
    await note(c, rid, "sudden_confusion")
    assert (await signals(c, rid))["level"] == "urgent"
    assert await sql(url, "select kind, telegram_sent_at is not null from alerts order by kind") == [
        ("acute_change", True),
        ("decline", False),
        ("observation_flag", False),
    ]
    assert [chat for chat, _ in telegram.sent] == [1001, 1002]


async def test_sudden_confusion_is_urgent_and_excludes_window(env) -> None:
    c, url, rid, device, telegram = env
    tz = ZoneInfo("Asia/Bishkek")
    now = datetime.now(UTC)
    inside = (await sql(url, DAILY_SESSION, r=rid, t=now - timedelta(days=1)))[0][0]
    outside = (await sql(url, DAILY_SESSION, r=rid, t=now - timedelta(days=3, hours=1)))[0][0]
    unwell = (await sql(url, DAILY_SESSION, r=rid, t=now - timedelta(hours=5)))[0][0]
    await sql(
        url,
        "update sessions set excluded_from_index = true, excluded_reason = 'unwell' where id = :s",
        s=unwell,
    )

    await note(c, rid, "sudden_confusion", MEMBER)
    out = await signals(c, rid)
    assert out["level"] == "urgent" and out["title"] == "Срочно сегодня" and "103" in out["text"]
    today = now.astimezone(tz).date()
    assert out["acute_window_until"] == (today + timedelta(days=14)).isoformat()
    rows = dict(
        (
            (sid, (excluded, reason))
            for sid, excluded, reason in await sql(
                url, "select id, excluded_from_index, excluded_reason from sessions"
            )
        )
    )
    assert rows[inside] == (True, "acute") and rows[unwell] == (True, "acute")
    assert rows[outside] == (False, None)
    alerts = await sql(url, "select kind, severity, telegram_sent_at is not null from alerts")
    assert alerts == [("acute_change", "critical", True)]
    assert len(telegram.sent) == 2  # только сообщение R4, без второго о повышении уровня
    assert dict(telegram.sent)[1001].startswith("🚑 Апа: отмечено внезапное ухудшение.")

    started = await c.post("/api/device/sessions", headers=device, json={"kind": "daily", "context": {}})
    assert started.status_code == 201, started.text
    future = await sql(
        url, "select excluded_reason from sessions where id = :s", s=started.json()["session_id"]
    )
    assert future == [("acute",)]


@pytest.mark.parametrize("age, level, severity", [(2, "urgent", "critical"), (4, "watch", "warning")])
async def test_backdated_r4_uses_occurrence(env, age: int, level: str, severity: str) -> None:
    c, url, rid, device, telegram = env
    when = datetime.now(UTC) - timedelta(days=age)
    day = when.astimezone(ZoneInfo("Asia/Bishkek")).date()
    inside = (await sql(url, DAILY_SESSION, r=rid, t=when - timedelta(days=2)))[0][0]
    outside = (await sql(url, DAILY_SESSION, r=rid, t=when - timedelta(days=3)))[0][0]
    await note(c, rid, "sudden_confusion", occurred_at=when.isoformat())
    out = await signals(c, rid)
    assert out["level"] == level
    assert out["acute_window_until"] == (day + timedelta(days=14)).isoformat()
    if level == "urgent":
        assert datetime.fromisoformat(out["acute_since"]) == when
        assert [chat for chat, _ in telegram.sent] == [1001, 1002]
    else:
        assert out["acute_since"] is None and telegram.sent == []
    alerts = await sql(
        url, "select kind, severity, payload->>'stale', telegram_sent_at is not null from alerts"
    )
    assert alerts == [("acute_change", severity, "true" if age == 4 else None, age == 2)]
    rows = dict(await sql(url, "select id, excluded_reason from sessions"))
    assert rows[inside] == "acute" and rows[outside] is None
    started = await c.post("/api/device/sessions", headers=device, json={"kind": "daily", "context": {}})
    assert started.status_code == 201 and started.json()["excluded_reason"] == "acute"


async def test_expired_r4_uses_local_midnights_across_dst_and_refreshes_later_snapshots(
    env, monkeypatch
) -> None:
    c, url, rid, device, telegram = env
    tz = ZoneInfo("Europe/Berlin")
    # Переход на летнее время (UTC+1 → UTC+2) находится внутри окна.
    when = datetime(2026, 3, 28, 23, 30, tzinfo=tz)
    clock_now = datetime(2026, 4, 17, 12, tzinfo=UTC)

    class JournalClock(datetime):
        @classmethod
        def now(cls, tz=None) -> datetime:
            return clock_now.astimezone(tz)

    monkeypatch.setattr(observations_api, "datetime", JournalClock)
    patch = await c.patch(f"/api/recipients/{rid}", headers=auth_header(OWNER), json={"timezone": tz.key})
    assert patch.status_code == 200
    start = datetime(2026, 3, 26, tzinfo=tz)
    end = datetime(2026, 4, 12, tzinfo=tz)
    times = (
        start - timedelta(microseconds=1),
        start,
        end - timedelta(microseconds=1),
        end,
    )
    ids = [(await sql(url, DAILY_SESSION, r=rid, t=moment))[0][0] for moment in times]
    later = end.date() + timedelta(days=1)
    await sql(
        url,
        "insert into index_snapshots (recipient_id, day, value, domains, metrics_used, baseline_ready) "
        "values (:r, :d, 100, '{}', '{}', true)",
        r=rid,
        d=later,
    )
    await note(c, rid, "sudden_confusion", occurred_at=when.isoformat())

    rows = dict(await sql(url, "select id, excluded_reason from sessions"))
    assert [rows[sid] for sid in ids] == [None, "acute", "acute", None]
    assert await sql(url, "select value from index_snapshots where day = :d", d=later) == [(None,)]
    assert await sql(url, "select acute_window_until from care_recipients") == [(None,)]
    assert await sql(url, "select severity, payload->>'stale' from alerts") == [("warning", "true")]
    assert telegram.sent == []
    started = await c.post("/api/device/sessions", headers=device, json={"kind": "daily", "context": {}})
    assert started.status_code == 201 and started.json()["excluded_reason"] is None


async def test_urgency_expires_72_hours_after_event_without_waiting_for_a_write(env, monkeypatch) -> None:
    c, _, rid, _, telegram = env
    when = datetime.now(UTC) - timedelta(days=2)
    await note(c, rid, "got_lost")
    await note(c, rid, "sudden_confusion", occurred_at=when.isoformat())
    assert (await signals(c, rid))["level"] == "urgent"
    telegram.sent.clear()

    class SignalsClock(datetime):
        @classmethod
        def now(cls, tz=None) -> datetime:
            return (when + timedelta(hours=72, microseconds=1)).astimezone(tz)

    monkeypatch.setattr(signals_api, "datetime", SignalsClock)
    monkeypatch.setattr(recipients_api, "datetime", SignalsClock)
    out = await signals(c, rid)
    assert out["level"] == "discuss" and out["acute_since"] is None
    assert out["acute_window_until"] is not None and telegram.sent == []
    headers = auth_header(MEMBER)
    detail = await c.get(f"/api/recipients/{rid}", headers=headers)
    listed = await c.get("/api/recipients", headers=headers)
    assert detail.json()["signal_level"] == listed.json()[0]["signal_level"] == "discuss"


async def test_resolve_closes_window_without_message(env) -> None:
    c, url, rid, device, telegram = env
    before = datetime.now(UTC) - timedelta(days=2)
    await note(c, rid, "sudden_confusion", occurred_at=before.isoformat())
    first = (await signals(c, rid))["acute_window_until"]
    await note(c, rid, "sudden_confusion", MEMBER)
    assert (await signals(c, rid))["acute_window_until"] > first
    assert await sql(url, "select severity from alerts where kind = 'acute_change'") == [
        ("critical",),
        ("critical",),
    ]
    assert [chat for chat, _ in telegram.sent] == [1001, 1002, 1001, 1002]
    telegram.sent.clear()
    resp = await c.post(f"/api/recipients/{rid}/acute/resolve?lang=ky", headers=auth_header(MEMBER))
    assert resp.status_code == 200, resp.text
    out = resp.json()
    assert out["level"] == "watch"  # запись `sudden_confusion` остаётся в дневнике, но уровень не «Срочно»
    assert out["acute_window_until"] is None and out["acute_since"] is None
    assert telegram.sent == []
    resolved = await sql(url, "select payload ? 'resolved_at' from alerts where kind = 'acute_change'")
    assert resolved == [(True,), (True,)]
    started = await c.post("/api/device/sessions", headers=device, json={"kind": "daily", "context": {}})
    reason = await sql(
        url, "select excluded_reason from sessions where id = :s", s=started.json()["session_id"]
    )
    assert reason == [(None,)]
    # Повторное закрытие ничего не ломает.
    again = await c.post(f"/api/recipients/{rid}/acute/resolve", headers=auth_header(OWNER))
    assert again.status_code == 200 and again.json()["level"] == "watch"


async def test_signals_private_to_circle(env) -> None:
    c, _, rid, _, _ = env
    stranger = auth_header(STRANGER)
    assert (await c.get(f"/api/recipients/{rid}/signals", headers=stranger)).status_code == 404
    assert (await c.post(f"/api/recipients/{rid}/acute/resolve", headers=stranger)).status_code == 404


async def test_telegram_failure_does_not_break_request(env) -> None:
    c, url, rid, _, telegram = env
    telegram.fail_chats.update(CHATS.values())
    await note(c, rid, "sudden_confusion")
    assert await sql(url, "select telegram_sent_at from alerts") == [(None,)]


async def test_telegram_failure_in_first_chat_preserves_other_delivery(env) -> None:
    c, url, rid, _, telegram = env
    telegram.fail_chats.add(CHATS[OWNER])
    await note(c, rid, "sudden_confusion")
    assert [chat for chat, _ in telegram.sent] == [CHATS[MEMBER]]
    assert telegram.sent[0][1].startswith("🚑 Апа: кескин начарлоо белгиленди.")
    assert await sql(url, "select telegram_sent_at is not null from alerts") == [(True,)]
