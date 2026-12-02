"""Тик планировщика на настоящей БД (ТЗ 8.7.3, 8.19, 15.2 «Планировщик» и «Утренняя отметка»)."""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.family import reminders as reminders_api
from app.main import create_app
from app.models import Alert
from app.services import scheduler
from app.services.scheduler import LOCK_ID, TickStats, tick
from app.services.telegram import Outgoing
from tests.api.conftest import client_for
from tests.api.test_devices import code_for, new_recipient, pair
from tests.api.test_recipients import OWNER, FakeStorage, sql
from tests.auth import auth_header, verifier
from tests.conftest import make_settings

TZ = ZoneInfo("Asia/Bishkek")
H = auth_header(OWNER)
SECRET = "cron-secret-for-tests-0123456789"


def local(day: int, hhmm: str) -> datetime:
    """`day` — день декабря 2026 (1 декабря — вторник)."""
    return datetime.fromisoformat(f"2026-12-{day:02d}T{hhmm}").replace(tzinfo=TZ)


class FakeSender:
    def __init__(self) -> None:
        self.sent: list[tuple[int, str]] = []

    async def send_message(self, chat_id: int, text: str) -> None:
        self.sent.append((chat_id, text))


@dataclass
class Env:
    c: httpx.AsyncClient
    url: str
    app: FastAPI
    sender: FakeSender
    clock: list[datetime]

    async def tick(self, at: datetime) -> TickStats:
        return await tick(
            self.app.state.engine,
            self.app.state.sessionmaker,
            self.sender,
            at,
            frontend_url="https://es.test",
            storage=self.app.state.storage,
        )

    async def recipient(self, **over: object) -> str:
        rid = await new_recipient(self.c, OWNER, **over)
        await sql(
            self.url,
            "insert into telegram_links (user_id, chat_id) values (:u, 777) on conflict do nothing",
            u=OWNER,
        )
        return rid

    async def reminder(self, rid: str, **over: object) -> dict:
        body = {"kind": "medication", "title": "Таблетки", "times": ["08:00"], **over}
        resp = await self.c.post(f"/api/recipients/{rid}/reminders", headers=H, json=body)
        assert resp.status_code == 201, resp.text
        return resp.json()

    async def events(self, reminder_id: str) -> list[tuple[datetime, str]]:
        rows = await sql(
            self.url,
            "select scheduled_for, status from reminder_events where reminder_id = :r order by 1",
            r=reminder_id,
        )
        return [(at.astimezone(TZ), status) for at, status in rows]

    async def alerts(self, kind: str) -> int:
        return (await sql(self.url, "select count(*) from alerts where kind = :k", k=kind))[0][0]


@pytest.fixture
async def env(clean_db: str, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[Env]:
    clock = [local(1, "07:00")]
    monkeypatch.setattr(reminders_api, "_now", lambda: clock[0])
    app = create_app(make_settings(DATABASE_URL=clean_db, CRON_SECRET=SECRET))
    app.state.token_verifier = verifier()
    app.state.storage = FakeStorage()
    sender = FakeSender()
    app.state.telegram = sender
    async with app.router.lifespan_context(app), client_for(app) as c:
        yield Env(c, clean_db, app, sender, clock)


# --- события и уведомления -------------------------------------------------------------------------


async def test_events_follow_days_of_week_in_bishkek(env: Env) -> None:
    rid = await env.recipient()
    # Только вторник и четверг (ISO 2 и 4): создано во вторник 07:00 → событие сегодня, в среду — нет.
    r = await env.reminder(rid, days_of_week=[2, 4])
    assert await env.events(r["id"]) == [(local(1, "08:00"), "pending")]
    stats = await env.tick(local(2, "09:00"))  # среда: на четверг событие появляется
    assert stats.events_created == 1
    # Вчерашнее неотмеченное за тот же тик стало «пропущено».
    assert await env.events(r["id"]) == [(local(1, "08:00"), "missed"), (local(3, "08:00"), "pending")]
    assert (await env.tick(local(2, "09:01"))).events_created == 0  # без дублей


async def test_two_ticks_notify_once_and_escalate_exactly_once(env: Env) -> None:
    rid = await env.recipient()
    r = await env.reminder(rid, escalate_after_min=30)
    first = await env.tick(local(1, "08:00"))
    second = await env.tick(local(1, "08:01"))
    assert (first.notified, second.notified) == (1, 0)
    assert (await env.tick(local(1, "08:29"))).missed == 0
    escalated = await env.tick(local(1, "08:30"))
    assert escalated.missed == 1 and escalated.telegram_sent == 1
    assert (await env.tick(local(1, "08:45"))).missed == 0
    assert await env.alerts("missed_reminder") == 1
    assert env.sender.sent == [(777, "💊 Апа: не отмечено «Таблетки» (08:00). Возможно, стоит позвонить.")]
    assert (await env.events(r["id"]))[0] == (local(1, "08:00"), "missed")
    sent_at = await sql(env.url, "select telegram_sent_at is not null from alerts")
    assert sent_at == [(True,)]


async def test_snooze_repeats_notification_at_snoozed_until(env: Env) -> None:
    rid = await env.recipient()
    await env.reminder(rid, escalate_after_min=60)
    await env.tick(local(1, "08:00"))
    await sql(env.url, "update reminder_events set snoozed_until = :t", t=local(1, "08:10"))
    assert (await env.tick(local(1, "08:09"))).renotified == 0
    assert (await env.tick(local(1, "08:10"))).renotified == 1
    assert await sql(
        env.url, "select status, snoozed_until from reminder_events order by scheduled_for limit 1"
    ) == [("notified", None)]
    # Срок эскалации всё равно считается от `scheduled_for`.
    await sql(env.url, "update reminder_events set snoozed_until = :t", t=local(1, "09:30"))
    assert (await env.tick(local(1, "09:00"))).missed == 1


async def test_without_confirmation_skipped_after_two_hours(env: Env) -> None:
    rid = await env.recipient()
    r = await env.reminder(rid, kind="water", title="Вода", times=["12:00"])
    await env.tick(local(1, "12:00"))
    assert (await env.tick(local(1, "13:59"))).skipped == 0
    stats = await env.tick(local(1, "14:00"))
    assert (stats.skipped, stats.missed) == (1, 0)
    assert (await env.events(r["id"]))[0][1] == "skipped"
    assert await env.alerts("missed_reminder") == 0


async def test_notification_window_includes_exactly_two_hours(env: Env) -> None:
    rid = await env.recipient()
    await env.reminder(rid, times=["07:59", "08:00", "10:01"], escalate_after_min=180)
    stats = await env.tick(local(1, "10:00"))
    assert (stats.notified, stats.missed) == (1, 0)
    assert await sql(
        env.url,
        "select status from reminder_events where scheduled_for <= :t order by scheduled_for",
        t=local(1, "10:00"),
    ) == [("pending",), ("notified",)]


async def test_locked_event_is_left_for_the_next_tick(env: Env) -> None:
    rid = await env.recipient()
    reminder = await env.reminder(rid)
    async with env.app.state.engine.begin() as conn:
        await conn.execute(
            text("select id from reminder_events where reminder_id = :r for update"),
            {"r": reminder["id"]},
        )
        assert (await env.tick(local(1, "08:30"))).missed == 0
    assert (await env.tick(local(1, "08:31"))).missed == 1
    assert await env.alerts("missed_reminder") == 1


async def test_tick_skips_recipient_locked_for_deletion(env: Env) -> None:
    rid = await env.recipient()
    await env.reminder(rid, days_of_week=[2, 4])
    now = local(2, "08:00")  # вторник просрочен, событие на четверг ещё не создано
    async with env.app.state.engine.begin() as conn:
        await conn.execute(text("select id from care_recipients where id = :r for update"), {"r": rid})
        stats = await env.tick(now)
        assert (stats.events_created, stats.missed) == (0, 0)
    retried = await env.tick(now)
    assert (retried.events_created, retried.missed) == (1, 1)


async def test_changed_reminder_keeps_tick_consistent(env: Env) -> None:
    rid = await env.recipient()
    r = await env.reminder(rid, times=["08:00", "21:00"])
    await env.tick(local(1, "08:00"))
    env.clock[0] = local(1, "09:00")
    patch = await env.c.patch(f"/api/reminders/{r['id']}", headers=H, json={"times": ["08:00", "22:00"]})
    assert patch.status_code == 200
    await env.tick(local(1, "09:01"))
    assert await env.events(r["id"]) == [
        (local(1, "08:00"), "missed"),  # прошедшее событие с исходом не пересоздаётся
        (local(1, "22:00"), "pending"),
        (local(2, "08:00"), "pending"),
        (local(2, "22:00"), "pending"),
    ]


async def test_advisory_lock_blocks_second_tick(env: Env) -> None:
    await env.recipient()
    async with env.app.state.engine.connect() as conn:
        assert await conn.scalar(text("select pg_try_advisory_lock(:k)"), {"k": LOCK_ID})
        stats = await env.tick(local(1, "08:00"))
        assert stats.locked is False and stats.events_created == 0
        await conn.scalar(text("select pg_advisory_unlock(:k)"), {"k": LOCK_ID})
    assert (await env.tick(local(1, "08:00"))).locked is True


# --- утренняя отметка ------------------------------------------------------------------------------


async def paired(env: Env, **over: object) -> str:
    rid = await env.recipient(**over)
    await sql(env.url, "update care_recipients set checkin_enabled = true where id = :r", r=rid)
    resp = await pair(env.c, (await code_for(env.c, rid, OWNER))["code"])
    assert resp.status_code == 200, resp.text
    await sql(env.url, "update care_recipients set last_seen_at = null, created_at = :t", t=local(1, "06:00"))
    return rid


async def test_checkin_missed_one_alert_per_day(env: Env) -> None:
    await paired(env)
    assert (await env.tick(local(1, "10:59"))).checkin_alerts == 0
    assert (await env.tick(local(1, "11:00"))).checkin_alerts == 1
    assert (await env.tick(local(1, "11:30"))).checkin_alerts == 0
    assert await env.alerts("checkin_missed") == 1
    assert await sql(env.url, "select created_at from alerts where kind = 'checkin_missed'") == [
        (local(1, "11:00"),)
    ]
    assert "нет утренней отметки" in env.sender.sent[-1][1]
    assert (await env.tick(local(2, "11:00"))).checkin_alerts == 1  # на следующий день — снова


async def test_activity_after_five_or_yesterday_checkin(env: Env) -> None:
    rid = await paired(env)
    await sql(
        env.url, "update care_recipients set last_seen_at = :t where id = :r", t=local(1, "05:10"), r=rid
    )
    assert (await env.tick(local(1, "11:00"))).checkin_alerts == 0
    await sql(
        env.url,
        "update care_recipients set last_seen_at = null, last_checkin_at = :t where id = :r",
        t=local(1, "09:00"),
        r=rid,
    )
    assert (await env.tick(local(2, "11:00"))).checkin_alerts == 1  # вчерашняя отметка не считается


async def test_checkin_needs_paired_phone(env: Env) -> None:
    rid = await env.recipient()
    await sql(env.url, "update care_recipients set checkin_enabled = true where id = :r", r=rid)
    assert (await env.tick(local(1, "12:00"))).checkin_alerts == 0


# --- ежедневные задачи и уборка --------------------------------------------------------------------


async def test_daily_job_once_at_20_with_iqcode_reminder(env: Env) -> None:
    rid = await env.recipient()
    await sql(
        env.url, "update care_recipients set created_at = :t", t=local(1, "07:00") - timedelta(days=100)
    )
    assert (await env.tick(local(1, "19:59"))).daily_jobs == 0
    stats = await env.tick(local(1, "20:00"))
    assert (stats.daily_jobs, stats.iqcode_reminders) == (1, 1)
    assert "пора заполнить опросник" in env.sender.sent[-1][1].lower()
    assert (await env.tick(local(1, "20:01"))).daily_jobs == 0
    assert await sql(
        env.url, "select last_daily_job_on, iqcode_reminded_on from care_recipients where id = :r", r=rid
    ) == [(local(1, "00:00").date(), local(1, "00:00").date())]
    later = await env.tick(local(2, "20:00"))
    assert (later.daily_jobs, later.iqcode_reminders) == (1, 0)  # не чаще раза в 7 дней
    assert (await env.tick(local(8, "20:00"))).iqcode_reminders == 1
    assert await sql(env.url, "select count(*) from index_snapshots where recipient_id = :r", r=rid) != [(0,)]


async def test_daily_job_without_index_in_supervised_mode(env: Env) -> None:
    rid = await env.recipient(support_level="supervised")
    assert (await env.tick(local(1, "20:00"))).daily_jobs == 1
    assert await sql(env.url, "select count(*) from index_snapshots where recipient_id = :r", r=rid) == [(0,)]


async def test_daily_jobs_use_recipient_local_day(env: Env) -> None:
    bishkek = await env.recipient()
    london = await env.recipient()
    await sql(env.url, "update care_recipients set timezone = 'UTC' where id = :r", r=london)
    assert (await env.tick(local(1, "20:00"))).daily_jobs == 1
    assert (await env.tick(local(2, "00:00"))).daily_jobs == 0
    assert (await env.tick(local(2, "02:00"))).daily_jobs == 1
    for rid in (bishkek, london):
        assert await sql(env.url, "select last_daily_job_on from care_recipients where id = :r", r=rid) == [
            (local(1, "20:00").date(),)
        ]


async def test_rolled_back_daily_job_does_not_send_and_other_recipient_runs(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    broken = uuid.UUID(await env.recipient())
    healthy = uuid.UUID(await env.recipient())
    refresh_signals = scheduler.refresh_signals

    async def run_rules(session: AsyncSession, rid: uuid.UUID, day: date, *, now: datetime) -> list[Alert]:
        assert await session.scalar(text("select 1 from index_snapshots where recipient_id = :r"), {"r": rid})
        alert = Alert(recipient_id=rid, kind="decline", severity="warning", created_at=now)
        session.add(alert)
        await session.flush()
        return [alert]

    async def refresh(session: AsyncSession, rid: uuid.UUID, now: datetime) -> list[Outgoing]:
        assert await session.scalar(text("select 1 from alerts where recipient_id = :r"), {"r": rid})
        if rid == broken:
            raise RuntimeError("signals failed after generating an alert")
        return await refresh_signals(session, rid, now)

    monkeypatch.setattr(scheduler, "run_rules", run_rules)
    monkeypatch.setattr(scheduler, "refresh_signals", refresh)
    stats = await env.tick(local(1, "20:00"))
    assert (stats.daily_jobs, stats.rule_alerts) == (1, 1)
    assert await sql(env.url, "select recipient_id from alerts where kind = 'decline'") == [(healthy,)]
    # Сводка сигналов тоже упоминает «ниже личной нормы» — берём только сообщение тревоги.
    declines = [message for _, message in env.sender.sent if message.startswith("📉")]
    assert len(declines) == 1 and declines[0].endswith(f"https://es.test/family/{healthy}")


async def test_cleanup_old_pings_and_expired_codes(env: Env) -> None:
    rid = await env.recipient()
    await code_for(env.c, rid, OWNER)
    # Срок кода — от даты теста, а не от реальных часов: иначе тест зависит от сегодняшнего дня.
    await sql(env.url, "update pairing_codes set expires_at = :t", t=local(1, "07:15"))
    for age in (8, 6):
        await sql(
            env.url,
            "insert into location_pings (recipient_id, lat, lng, created_at) values (:r, 42.8, 74.6, :t)",
            r=rid,
            t=local(1, "07:00") - timedelta(days=age),
        )
    stats = await env.tick(local(2, "07:00"))  # код привязки живёт меньше суток
    assert stats.cleaned == 2
    assert await sql(env.url, "select count(*) from location_pings") == [(1,)]
    assert await sql(env.url, "select count(*) from pairing_codes") == [(0,)]


async def test_cleanup_keeps_latest_ping_and_deletes_token_at_expiry(env: Env) -> None:
    rid = await env.recipient()
    now = local(1, "07:00")
    await sql(
        env.url,
        "insert into location_pings (recipient_id, lat, lng, created_at) values (:r, 42.8, 74.6, :t)",
        r=rid,
        t=now - timedelta(days=8),
    )
    for token, expiry in (("expired", now), ("current", now + timedelta(seconds=1))):
        await sql(
            env.url,
            "insert into telegram_link_tokens (token_hash, user_id, expires_at) values (:h, :u, :t)",
            h=token,
            u=OWNER,
            t=expiry,
        )
    assert (await env.tick(now)).cleaned == 1
    assert await sql(env.url, "select count(*) from location_pings") == [(1,)]
    assert await sql(env.url, "select token_hash from telegram_link_tokens") == [("current",)]


async def test_cleanup_retries_audio_delete_and_keeps_test_metrics(env: Env) -> None:
    rid = await env.recipient()
    now = local(1, "07:00")
    storage: FakeStorage = env.app.state.storage
    for path, created in (
        ("old.ogg", now - timedelta(days=90, seconds=1)),
        ("current.ogg", now - timedelta(days=90)),
    ):
        await storage.upload(path, b"test audio", "audio/ogg")
        await sql(
            env.url,
            """
            insert into speech_tests (recipient_id, status, audio_path, metrics, created_at)
            values (:r, 'unavailable', :p, '{"n": 1}', :t)
            """,
            r=rid,
            p=path,
            t=created,
        )
    storage.fail = True
    assert (await env.tick(now)).cleaned == 0
    assert set(storage.objects) == {"old.ogg", "current.ogg"}
    storage.fail = False
    assert (await env.tick(now)).cleaned == 1
    assert (await env.tick(now)).cleaned == 0
    assert set(storage.objects) == {"current.ogg"}
    assert await sql(
        env.url, "select audio_path, (metrics->>'n')::int from speech_tests order by created_at"
    ) == [
        (None, 1),
        ("current.ogg", 1),
    ]


# --- эндпоинт -----------------------------------------------------------------------------------


async def test_tick_endpoint_requires_cron_secret(env: Env) -> None:
    assert (await env.c.post("/api/internal/tick")).status_code == 401
    assert (await env.c.post("/api/internal/tick", headers={"X-Cron-Secret": "wrong"})).status_code == 401
    ok = await env.c.post("/api/internal/tick", headers={"X-Cron-Secret": SECRET})
    assert ok.status_code == 200, ok.text
    assert ok.json()["locked"] is True and "duration_ms" in ok.json()


async def test_tick_endpoint_closed_without_configured_secret(clean_db: str) -> None:
    app = create_app(make_settings(DATABASE_URL=clean_db, CRON_SECRET=""))
    async with app.router.lifespan_context(app), client_for(app) as c:
        assert (await c.post("/api/internal/tick", headers={"X-Cron-Secret": ""})).status_code == 401


async def test_tick_on_empty_database(env: Env) -> None:
    stats = await env.tick(local(1, "20:00"))
    assert stats.locked and stats.daily_jobs == 0
