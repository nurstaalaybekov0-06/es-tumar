"""Задача 3.5: сигналы, R4 по дневнику, окно острого состояния, Telegram (ТЗ 8.24, 15.2 «Сигналы»)."""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import httpx
import pytest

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


class FakeTelegram:
    def __init__(self) -> None:
        self.sent: list[tuple[int, str]] = []
        self.fail = False

    async def send_message(self, chat_id: int, text: str) -> None:
        if self.fail:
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
    assert out["sources"][1]["reasons"][0]["text"] == "Дневник: заблудился(ась), не мог(ла) найти дорогу"
    assert sorted(chat for chat, _ in telegram.sent) == [1001, 1002]  # по одному сообщению каждому
    ru = dict(telegram.sent)[1001]
    assert ru.startswith("🔔 Апа: Обсудите с врачом.") and "заблудился" in ru
    assert dict(telegram.sent)[1002].startswith("🔔 Апа: Дарыгер менен талкуулаңыз.")

    telegram.sent.clear()
    await note(c, rid, "got_lost", MEMBER)  # тот же уровень — без сообщений
    assert telegram.sent == []
    assert (await c.delete(f"/api/journal/{entry['id']}", headers=auth_header(OWNER))).status_code == 204
    assert (await signals(c, rid))["level"] == "discuss"
    await sql(url, "delete from journal_entries")
    await note(c, rid, "other")  # понижение до «Наблюдаем» — без сообщений
    assert (await signals(c, rid))["level"] == "watch" and telegram.sent == []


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


async def test_sudden_confusion_is_urgent_and_excludes_window(env) -> None:
    c, url, rid, device, telegram = env
    tz = ZoneInfo("Asia/Bishkek")
    now = datetime.now(UTC)
    insert = (
        "insert into sessions (recipient_id, kind, started_at, support_level, context) "
        "values (:r, 'daily', :t, 'independent', '{}') returning id"
    )
    inside = (await sql(url, insert, r=rid, t=now - timedelta(days=1)))[0][0]
    outside = (await sql(url, insert, r=rid, t=now - timedelta(days=3, hours=1)))[0][0]
    unwell = (await sql(url, insert, r=rid, t=now - timedelta(hours=5)))[0][0]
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


async def test_old_event_anchors_window_to_occurrence(env) -> None:
    c, url, rid, _, _ = env
    when = datetime.now(UTC) - timedelta(days=20)
    await note(c, rid, "sudden_confusion", occurred_at=when.isoformat())
    window = await sql(url, "select acute_window_until from care_recipients where id = :r", r=rid)
    assert window == [(when.astimezone(ZoneInfo("Asia/Bishkek")).date() + timedelta(days=14),)]


async def test_resolve_closes_window_without_message(env) -> None:
    c, url, rid, device, telegram = env
    await note(c, rid, "sudden_confusion")
    telegram.sent.clear()
    resp = await c.post(f"/api/recipients/{rid}/acute/resolve?lang=ky", headers=auth_header(MEMBER))
    assert resp.status_code == 200, resp.text
    out = resp.json()
    assert out["level"] == "watch"  # запись `sudden_confusion` остаётся в дневнике, но уровень не «Срочно»
    assert out["acute_window_until"] is None and out["acute_since"] is None
    assert telegram.sent == []
    resolved = await sql(url, "select payload ? 'resolved_at' from alerts where kind = 'acute_change'")
    assert resolved == [(True,)]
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
    telegram.fail = True
    await note(c, rid, "sudden_confusion")
    assert await sql(url, "select telegram_sent_at from alerts") == [(None,)]
