"""Задача 4.3: Telegram-бот — Bot API через httpx, привязка, вебхук, команды (ТЗ 8.8, 15.2)."""

from __future__ import annotations

import asyncio
import json
import logging
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from itertools import count
from string import Formatter
from unittest.mock import AsyncMock
from zoneinfo import ZoneInfo

import httpx
import pytest

from app.db import create_engine, create_sessionmaker
from app.i18n.telegram import BOT, DELAYED_NOTE, TEMPLATES, render
from app.main import create_app
from app.middleware import MAX_JSON_BODY
from app.models import CareRecipient, TelegramLink
from app.schemas.dashboard import IndexOut, MedicationOut
from app.security import hash_token
from app.services import telegram_bot
from app.services.telegram import (
    BotApi,
    LogTelegramSender,
    Outgoing,
    TelegramApiError,
    create_sender,
    deliver,
    is_delayed,
)
from app.services.telegram_bot import ago, parse_command, run_polling
from tests.api.conftest import client_for
from tests.api.test_recipients import FakeStorage, add_member, sql
from tests.api.test_sessions import device_for
from tests.auth import auth_header, verifier
from tests.conftest import make_settings

OWNER = uuid.uuid4()
MEMBER = uuid.uuid4()
SECRET = "webhook-secret_1"
BOT_TOKEN = "123456:SECRET-bot-token"
WEBHOOK_HEADERS = {"X-Telegram-Bot-Api-Secret-Token": SECRET}
MESSAGE_IDS = count(1)


class FakeTelegram:
    def __init__(self) -> None:
        self.sent: list[tuple[int, str]] = []
        self.locations: list[tuple[int, float, float, float | None]] = []
        self.documents: list[tuple[int, str]] = []

    async def send_message(self, chat_id: int, text: str) -> None:
        self.sent.append((chat_id, text))

    async def send_location(
        self, chat_id: int, lat: float, lng: float, accuracy_m: float | None = None
    ) -> None:
        self.locations.append((chat_id, lat, lng, accuracy_m))

    async def send_document(
        self, chat_id: int, filename: str, content: bytes, caption: str | None = None
    ) -> None:
        self.documents.append((chat_id, filename))

    def texts(self, chat_id: int) -> list[str]:
        return [text for chat, text in self.sent if chat == chat_id]


def update(
    chat_id: int, text: str, *, chat_type: str = "private", language: str = "ru", uid: int | None = None
) -> dict:
    uid = next(MESSAGE_IDS) if uid is None else uid
    return {
        "update_id": uid,
        "message": {
            "message_id": uid,
            "date": 0,
            "chat": {"id": chat_id, "type": chat_type},
            "from": {
                "id": chat_id,
                "is_bot": False,
                "first_name": "A",
                "username": "fam",
                "language_code": language,
            },
            "text": text,
        },
    }


# --- без БД: Bot API, разбор команд, тексты ---------------------------------------------------------


def mock_api(responses: dict[str, dict] | None = None) -> tuple[BotApi, list[httpx.Request]]:
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        method = request.url.path.rsplit("/", 1)[-1]
        return httpx.Response(200, json=(responses or {}).get(method, {"ok": True, "result": True}))

    return BotApi(BOT_TOKEN, client=httpx.AsyncClient(transport=httpx.MockTransport(handler))), requests


async def test_bot_api_methods() -> None:
    api, requests = mock_api()
    await api.send_message(42, "Привет")
    await api.send_location(42, 42.87, 74.59, accuracy_m=5000)
    await api.send_document(42, "report.pdf", b"%PDF-1.4", caption="Отчёт")
    await api.set_webhook("https://api.es.kg/api/telegram/webhook", SECRET)
    await api.aclose()
    paths = [r.url.path for r in requests]
    assert paths == [
        f"/bot{BOT_TOKEN}/sendMessage",
        f"/bot{BOT_TOKEN}/sendLocation",
        f"/bot{BOT_TOKEN}/sendDocument",
        f"/bot{BOT_TOKEN}/setWebhook",
    ]
    assert json.loads(requests[0].content) == {
        "chat_id": 42,
        "text": "Привет",
        "link_preview_options": {"is_disabled": True},
    }
    location = json.loads(requests[1].content)
    assert location == {"chat_id": 42, "latitude": 42.87, "longitude": 74.59, "horizontal_accuracy": 1500}
    assert b'filename="report.pdf"' in requests[2].content and b"%PDF-1.4" in requests[2].content
    assert json.loads(requests[3].content) == {
        "url": "https://api.es.kg/api/telegram/webhook",
        "secret_token": SECRET,
        "allowed_updates": ["message"],
    }


async def test_bot_api_errors_hide_token() -> None:
    api, _ = mock_api(
        {
            "sendMessage": {
                "ok": False,
                "error_code": 429,
                "description": f"Request uses {BOT_TOKEN}",
                "parameters": {"retry_after": 7},
            }
        }
    )
    with pytest.raises(TelegramApiError) as limited:
        await api.send_message(1, "x")
    assert limited.value.code == 429 and limited.value.retry_after == 7
    assert BOT_TOKEN not in str(limited.value)
    await api.aclose()

    def broken(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"cannot connect to {request.url}")

    down = BotApi(BOT_TOKEN, client=httpx.AsyncClient(transport=httpx.MockTransport(broken)))
    with pytest.raises(TelegramApiError) as failed:
        await down.send_message(1, "x")
    assert BOT_TOKEN not in str(failed.value) and failed.value.__cause__ is None
    assert failed.value.__suppress_context__
    await down.aclose()


@pytest.mark.parametrize(
    ("status", "body"),
    [
        (502, {"ok": True, "result": []}),
        (200, {"ok": False, "parameters": [BOT_TOKEN], "error_code": BOT_TOKEN}),
        (200, {"ok": True, "result": 123}),
    ],
)
async def test_bot_api_rejects_bad_poll_response(status: int, body: dict) -> None:
    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json=body)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(TelegramApiError) as exc:
            await BotApi(BOT_TOKEN, client=client).get_updates(None)
    assert BOT_TOKEN not in str(exc.value)


def test_create_sender_by_mode() -> None:
    assert isinstance(
        create_sender(make_settings(TELEGRAM_MODE="off", TELEGRAM_BOT_TOKEN=BOT_TOKEN)), LogTelegramSender
    )
    assert isinstance(create_sender(make_settings(TELEGRAM_MODE="polling")), LogTelegramSender)
    assert isinstance(
        create_sender(make_settings(TELEGRAM_MODE="webhook", TELEGRAM_BOT_TOKEN=BOT_TOKEN)), BotApi
    )


def test_parse_command_and_ago() -> None:
    assert parse_command("/start abc_-1") == ("start", "abc_-1")
    assert parse_command("/Status@EsKgBot") == ("status", "")
    assert parse_command("привет") is None
    assert ago("ru", timedelta(seconds=30)) == "только что"
    assert ago("ru", timedelta(minutes=12)) == "12 мин назад"
    assert ago("ru", timedelta(hours=5, minutes=59)) == "5 ч назад"
    assert ago("ru", timedelta(days=3)) == "3 дн. назад"
    assert ago("ky", timedelta(minutes=3)) == "3 мүн. мурун"


def test_texts_keys_and_gender_neutral() -> None:
    assert set(BOT["ru"]) == set(BOT["ky"]) and set(DELAYED_NOTE) == {"ru", "ky"}
    assert set(TEMPLATES["ru"]) == set(TEMPLATES["ky"])
    # Все типы из ТЗ 8.8.4 (падение — два варианта: нет ответа и «Нужна помощь»).
    assert {
        "sos",
        "lost",
        "fall",
        "fall_help",
        "fall_ok",
        "geofence_exit",
        "geofence_exit_night",
        "geofence_return",
        "missed_reminder",
        "decline",
        "clock_drop",
        "checkin_missed",
        "lost_found",
        "lost_found_no_coords",
        "acute_change",
        "observation_flag",
        "mood_flag",
    } <= set(TEMPLATES["ru"])
    for lang in ("ru", "ky"):
        for text in [*TEMPLATES[lang].values(), *BOT[lang].values()]:
            assert all(ending not in text for ending in ("(а)", "(ла)", "(ась)")), text
    for translations in (TEMPLATES, BOT):
        for key, text in translations["ru"].items():
            assert {field for _, field, _, _ in Formatter().parse(text) if field is not None} == {
                field for _, field, _, _ in Formatter().parse(translations["ky"][key]) if field is not None
            }
    assert "Телефон нашедшего: не указан" in render("ru", "lost_found", name="Апа", params={})


def test_delayed_note() -> None:
    now = datetime.now(UTC)
    assert is_delayed(now - timedelta(minutes=6), now)
    assert not is_delayed(now - timedelta(minutes=5), now)
    assert is_delayed(now - timedelta(minutes=5, microseconds=1), now)
    assert not is_delayed(now + timedelta(minutes=5), now)
    assert not is_delayed(now - timedelta(minutes=4), now) and not is_delayed(None, now)
    text = render("ru", "geofence_return", name="Апа", params={}, delayed=True)
    assert text == "✅ Апа: снова в безопасной зоне.\n(отправлено с задержкой: нет интернета)"


async def test_polling_deletes_webhook_and_advances_offset(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(telegram_bot, "POLL_RETRY_MIN_S", 0)
    monkeypatch.setattr(telegram_bot, "POLL_MIN_INTERVAL_S", 0)
    calls: list[tuple[str, int | None]] = []
    handled: list[int] = []
    done = asyncio.Event()

    class FakeApi:
        failed = False

        async def delete_webhook(self) -> None:
            calls.append(("deleteWebhook", None))

        async def get_updates(self, offset: int | None) -> list[dict]:
            calls.append(("getUpdates", offset))
            if not self.failed:
                self.failed = True
                raise TelegramApiError("getUpdates", None, "ConnectError")
            if offset is None:
                return [update(1, "/help", uid=11), {"update_id": True}, update(1, "/help", uid=10)]
            done.set()
            await asyncio.Event().wait()
            return []

    async def fake_process(sessionmaker, sender, upd, *, now, frontend_url) -> None:
        handled.append(upd["update_id"])

    monkeypatch.setattr(telegram_bot, "process_update", fake_process)
    task = asyncio.create_task(run_polling(FakeApi(), None, FakeTelegram(), frontend_url="http://x"))  # type: ignore[arg-type]
    await asyncio.wait_for(done.wait(), 2)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert calls == [("deleteWebhook", None), ("getUpdates", None), ("getUpdates", None), ("getUpdates", 12)]
    assert handled == [10, 11]


async def test_polling_retries_webhook_removal_and_yields_on_empty(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[str] = []
    sleeps: list[float] = []

    def handler(request: httpx.Request) -> httpx.Response:
        method = request.url.path.rsplit("/", 1)[-1]
        calls.append(method)
        if len(calls) <= 2:
            return httpx.Response(429, json={"ok": False, "parameters": {"retry_after": 9}})
        return httpx.Response(200, json={"ok": True, "result": True if method == "deleteWebhook" else []})

    async def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)
        if len(sleeps) == 3:
            raise asyncio.CancelledError

    monkeypatch.setattr(telegram_bot.asyncio, "sleep", fake_sleep)
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(asyncio.CancelledError):
            await run_polling(BotApi(BOT_TOKEN, client), None, FakeTelegram(), frontend_url="http://x")  # type: ignore[arg-type]
    assert calls == ["deleteWebhook", "deleteWebhook", "deleteWebhook", "getUpdates"]
    assert sleeps[:2] == [9, 9]
    assert 0 < sleeps[2] <= telegram_bot.POLL_MIN_INTERVAL_S


async def test_webhook_mode_sets_webhook_on_startup() -> None:
    app = create_app(
        make_settings(
            TELEGRAM_MODE="webhook",
            TELEGRAM_BOT_TOKEN=BOT_TOKEN,
            TELEGRAM_WEBHOOK_SECRET=SECRET,
            PUBLIC_BACKEND_URL="https://api.es.kg/",
        )
    )
    await app.state.telegram.aclose()
    app.state.telegram, requests = mock_api()
    async with app.router.lifespan_context(app):
        pass
    assert [r.url.path.rsplit("/", 1)[-1] for r in requests] == ["setWebhook"]
    assert json.loads(requests[0].content)["url"] == "https://api.es.kg/api/telegram/webhook"


async def test_polling_lifespan_cancels_task_before_closing_client(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    started = asyncio.Event()
    stopped = asyncio.Event()

    async def polling(*args: object, **kwargs: object) -> None:
        started.set()
        try:
            await asyncio.Future()
        finally:
            stopped.set()

    monkeypatch.setattr("app.main.run_polling", polling)
    app = create_app(make_settings(TELEGRAM_MODE="polling", TELEGRAM_BOT_TOKEN=BOT_TOKEN))
    api = app.state.telegram
    async with app.router.lifespan_context(app):
        await asyncio.wait_for(started.wait(), 1)
        assert not api._client.is_closed
    assert stopped.is_set() and api._client.is_closed


async def test_webhook_start_logs_only_safe_error(caplog: pytest.LogCaptureFixture) -> None:
    app = create_app(
        make_settings(TELEGRAM_MODE="webhook", TELEGRAM_BOT_TOKEN=BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET=SECRET)
    )
    await app.state.telegram.aclose()
    app.state.telegram, _ = mock_api(
        {"setWebhook": {"ok": False, "error_code": 400, "description": f"{BOT_TOKEN} {SECRET}"}}
    )
    with caplog.at_level(logging.INFO):
        async with app.router.lifespan_context(app):
            pass
    assert "TELEGRAM_SET_WEBHOOK_FAILED setWebhook: 400 Bot API error" in caplog.messages
    assert BOT_TOKEN not in caplog.text and SECRET not in caplog.text


async def test_webhook_rejects_wrong_secret() -> None:
    for mode, configured, header in (
        ("webhook", SECRET, None),
        ("webhook", SECRET, "wrong"),
        ("webhook", "", SECRET),
        ("polling", SECRET, SECRET),
    ):
        app = create_app(make_settings(TELEGRAM_MODE=mode, TELEGRAM_WEBHOOK_SECRET=configured))
        async with client_for(app) as c:
            headers = {} if header is None else {"X-Telegram-Bot-Api-Secret-Token": header}
            resp = await c.post("/api/telegram/webhook", json=update(1, "/help"), headers=headers)
        assert resp.status_code == 401


async def test_webhook_validates_stream_and_acks_processing_failure(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    app = create_app(make_settings(TELEGRAM_MODE="webhook", TELEGRAM_WEBHOOK_SECRET=SECRET))
    app.state.sessionmaker = None
    processor = AsyncMock(side_effect=RuntimeError(BOT_TOKEN))
    monkeypatch.setattr("app.api.telegram.process_update", processor)

    async def oversized() -> AsyncIterator[bytes]:
        yield b" " * MAX_JSON_BODY
        yield b"x"

    async with client_for(app) as c:
        for invalid in (b"[1]", b'{"update_id":true}', b"{", b"[" * 2000):
            resp = await c.post("/api/telegram/webhook", content=invalid, headers=WEBHOOK_HEADERS)
            assert resp.status_code == 400
        resp = await c.post("/api/telegram/webhook", content=oversized(), headers=WEBHOOK_HEADERS)
        assert resp.status_code == 413 and resp.json()["code"] == "PAYLOAD_TOO_LARGE"
        resp = await c.post("/api/telegram/webhook", content=oversized())
        assert resp.status_code == 401
        processor.assert_not_awaited()
        resp = await c.post("/api/telegram/webhook", json=update(1, "/help"), headers=WEBHOOK_HEADERS)
    processor.assert_awaited_once()
    assert resp.status_code == 200 and resp.json() == {"ok": True}
    assert "TELEGRAM_WEBHOOK_FAILED RuntimeError" in caplog.messages and BOT_TOKEN not in caplog.text


async def test_group_commands_return_before_reading_links() -> None:
    session = AsyncMock(spec_set=[])
    sender = FakeTelegram()
    for command in ("/start private-link-token", "/status", "/where", "/stop", "/report"):
        upd = update(-100, command, chat_type="supergroup")
        await telegram_bot.handle_update(session, sender, upd, now=datetime.now(UTC), frontend_url="http://x")
    assert sender.texts(-100) == [BOT["ru"]["private_only"]] * 5
    assert sender.locations == [] and sender.documents == []


async def test_stale_stop_and_status_do_not_operate_on_new_link() -> None:
    session = AsyncMock()
    session.scalar.return_value = TelegramLink(user_id=MEMBER, chat_id=42, start_message_id=100)
    sender = FakeTelegram()
    for text in ("/stop", "/status", "/where", "/start token"):
        upd = update(42, text, uid=99)
        await telegram_bot.handle_update(session, sender, upd, now=datetime.now(UTC), frontend_url="http://x")
    assert session.scalar.await_count == 4
    assert session.execute.await_count == 2  # только блокировки /stop и /start
    session.commit.assert_not_awaited()
    assert sender.sent == [] and sender.locations == []


async def test_status_branches_and_window(monkeypatch: pytest.MonkeyPatch) -> None:
    session = AsyncMock()
    monkeypatch.setattr(
        telegram_bot,
        "load_medication",
        AsyncMock(return_value=MedicationOut(today=[], adherence_7d=None, adherence_30d=None)),
    )
    index = AsyncMock()
    monkeypatch.setattr(telegram_bot, "load_index", index)
    recipient = CareRecipient(display_name="Апа")
    now = datetime.now(UTC)
    for data, expected in (
        ({"calculated": False}, BOT["ru"]["status_index_off"]),
        ({"sessions_to_baseline": 3}, BOT["ru"]["status_index_collecting"]),
        ({"sessions_to_baseline": 0}, BOT["ru"]["status_index_none"]),
        (
            {"baseline_ready": True, "value": 90.5, "trend": -2.5},
            "Индекс «Эс»: 91, на 2 ниже, чем 4 недели назад",
        ),
    ):
        index.return_value = IndexOut(
            **(
                {
                    "calculated": True,
                    "baseline_ready": False,
                    "sessions_to_baseline": None,
                    "value": None,
                    "label": None,
                    "trend": None,
                    "domains": [],
                    "points": [],
                    "checks": [],
                    "support_level_changed_at": None,
                }
                | data
            )
        )
        assert (await telegram_bot._status(session, recipient, "ru", now)).endswith(expected)
        index.assert_awaited_with(session, recipient, 90, now)
    assert list(telegram_bot._status_messages(["а" * 2047] * 3)) == [
        "а" * 2047 + "\n\n" + "а" * 2047,
        "а" * 2047,
    ]


# --- с БД: привязка и команды ------------------------------------------------------------------------


@pytest.fixture
async def env(clean_db: str) -> AsyncIterator[tuple[httpx.AsyncClient, str, str, FakeTelegram]]:
    app = create_app(
        make_settings(
            DATABASE_URL=clean_db,
            TELEGRAM_MODE="webhook",
            TELEGRAM_BOT_TOKEN=BOT_TOKEN,
            TELEGRAM_BOT_USERNAME="@EsKgBot",
            TELEGRAM_WEBHOOK_SECRET=SECRET,
            PUBLIC_FRONTEND_URL="https://es.example.app",
        )
    )
    app.state.token_verifier = verifier()
    app.state.storage = FakeStorage()
    fake = FakeTelegram()
    await app.state.telegram.aclose()
    app.state.telegram = fake
    async with app.router.lifespan_context(app), client_for(app) as c:
        rid, _ = await device_for(c, OWNER)
        await add_member(clean_db, rid, MEMBER)
        yield c, clean_db, rid, fake


async def link_token(c: httpx.AsyncClient, user: uuid.UUID) -> str:
    resp = await c.post("/api/telegram/link-token", headers=auth_header(user))
    assert resp.status_code == 201, resp.text
    return resp.json()["deep_link"].split("?start=", 1)[1]


async def hook(c: httpx.AsyncClient, chat_id: int, text: str, **kw: object) -> None:
    resp = await c.post(
        "/api/telegram/webhook",
        json=update(chat_id, text, **kw),  # type: ignore[arg-type]
        headers=WEBHOOK_HEADERS,
    )
    assert resp.status_code == 200 and resp.json() == {"ok": True}


async def linked(c: httpx.AsyncClient, user: uuid.UUID) -> bool:
    return (await c.get("/api/me", headers=auth_header(user))).json()["telegram_linked"]


async def test_link_token_stores_only_hash(env) -> None:
    c, url, _, _ = env
    before = datetime.now(UTC)
    resp = await c.post("/api/telegram/link-token", headers=auth_header(OWNER))
    assert resp.status_code == 201 and resp.headers["cache-control"] == "no-store"
    body = resp.json()
    assert body["deep_link"].startswith("https://t.me/EsKgBot?start=")
    token = body["deep_link"].split("?start=", 1)[1]
    assert 16 <= len(token) <= 64 and all(ch.isalnum() or ch in "_-" for ch in token)
    expires = datetime.fromisoformat(body["expires_at"])
    assert timedelta(minutes=14) < expires - before <= timedelta(minutes=15, seconds=5)
    rows = await sql(url, "select token_hash, user_id from telegram_link_tokens")
    assert [(r[0], r[1]) for r in rows] == [(hash_token(token), OWNER)]
    # Новая ссылка заменяет неиспользованную старую.
    second = await link_token(c, OWNER)
    rows = await sql(url, "select token_hash from telegram_link_tokens")
    assert [r[0] for r in rows] == [hash_token(second)]
    assert (await c.post("/api/telegram/link-token")).status_code == 401


async def test_link_token_without_bot_username(clean_db: str) -> None:
    app = create_app(make_settings(DATABASE_URL=clean_db))
    app.state.token_verifier = verifier()
    async with app.router.lifespan_context(app), client_for(app) as c:
        resp = await c.post("/api/telegram/link-token", headers=auth_header(OWNER))
    assert resp.status_code == 503 and resp.json()["code"] == "TELEGRAM_UNAVAILABLE"


async def test_start_links_chat_and_stop_unlinks(env) -> None:
    c, url, _, fake = env
    await sql(url, "insert into profiles (id, full_name, locale) values (:u, 'Бакыт', 'ky')", u=MEMBER)
    await hook(c, 500, "/start")
    assert (
        "Подключить Telegram" in fake.texts(500)[-1]
        and "https://es.example.app/family/account" in fake.texts(500)[-1]
    )

    token = await link_token(c, MEMBER)
    start_id = next(MESSAGE_IDS)
    await hook(c, 500, f"/start {token}", language="ru", uid=start_id)
    assert fake.texts(500)[-1].startswith("Даяр!")  # язык профиля, а не Telegram
    assert await linked(c, MEMBER)
    rows = await sql(url, "select user_id, chat_id, username from telegram_links")
    assert [tuple(r) for r in rows] == [(MEMBER, 500, "fam")]
    # Повторная доставка того же /start — тот же ответ; из другого чата ссылка уже не работает.
    await hook(c, 500, f"/start {token}", uid=start_id)
    assert fake.texts(500)[-1].startswith("Даяр!")
    await hook(c, 500, f"/start {token}")
    assert fake.texts(500)[-1].startswith("Шилтеменин мөөнөтү бүттү")
    await hook(c, 501, f"/start {token}")
    assert fake.texts(501)[-1].startswith("Ссылка устарела")
    await hook(c, 500, "/start")
    assert fake.texts(500)[-1].startswith("Telegram туташкан")

    await hook(c, 500, "/stop")
    assert fake.texts(500)[-1].startswith("Билдирүүлөр өчүрүлдү")
    assert not await linked(c, MEMBER)
    await hook(c, 500, "/status", language="ky")
    assert fake.texts(500)[-1].startswith("Telegram кабинетке али туташа элек")


async def test_expired_and_malformed_tokens(env) -> None:
    c, url, _, fake = env
    token = await link_token(c, OWNER)
    await sql(url, "update telegram_link_tokens set expires_at = now() - interval '1 second'")
    await hook(c, 600, f"/start {token}")
    await hook(c, 600, "/start " + "x" * 65)
    await hook(c, 600, "/start not a token")
    assert all(t.startswith("Ссылка устарела") for t in fake.texts(600)) and len(fake.texts(600)) == 3
    assert not await linked(c, OWNER)


async def test_relink_moves_chat_and_user(env) -> None:
    c, url, _, fake = env
    await hook(c, 700, f"/start {await link_token(c, OWNER)}")
    await hook(c, 701, f"/start {await link_token(c, MEMBER)}")
    # Тот же пользователь переходит в другой чат, а чат 701 переходит к владельцу.
    await hook(c, 702, f"/start {await link_token(c, OWNER)}")
    await hook(c, 701, f"/start {await link_token(c, OWNER)}")
    await hook(c, 701, f"/start {await link_token(c, OWNER)}")  # новая ссылка в тот же чат
    assert fake.texts(701)[-1].startswith("Готово!")
    rows = await sql(url, "select user_id, chat_id from telegram_links order by chat_id")
    assert [tuple(r) for r in rows] == [(OWNER, 701)]
    assert not await linked(c, MEMBER)


async def test_concurrent_starts_consume_one_token_once(env) -> None:
    c, url, _, fake = env
    token = await link_token(c, OWNER)
    start_id = next(MESSAGE_IDS)
    await asyncio.gather(
        hook(c, 710, f"/start {token}", uid=start_id),
        hook(c, 710, f"/start {token}", uid=start_id),
    )
    assert len(fake.texts(710)) == 2 and all(t.startswith("Готово!") for t in fake.texts(710))
    await hook(c, 711, f"/start {token}")
    assert fake.texts(711)[-1].startswith("Ссылка устарела")
    assert await sql(url, "select chat_id, start_message_id from telegram_links") == [(710, start_id)]


async def test_concurrent_links_to_same_chat_end_at_newest_start(env) -> None:
    c, url, _, _ = env
    first, second = await asyncio.gather(link_token(c, OWNER), link_token(c, MEMBER))
    first_id, second_id = next(MESSAGE_IDS), next(MESSAGE_IDS)
    await asyncio.gather(
        hook(c, 712, f"/start {first}", uid=first_id),
        hook(c, 712, f"/start {second}", uid=second_id),
    )
    assert await sql(url, "select user_id, start_message_id from telegram_links") == [(MEMBER, second_id)]
    stop_id = next(MESSAGE_IDS)
    await hook(c, 712, "/stop", uid=stop_id)
    await hook(c, 712, f"/start {await link_token(c, OWNER)}")
    await hook(c, 712, "/stop", uid=stop_id)
    assert await linked(c, OWNER)


async def test_delete_link_from_cabinet(env) -> None:
    c, _, _, fake = env
    await hook(c, 800, f"/start {await link_token(c, OWNER)}")
    assert await linked(c, OWNER)
    pending = await link_token(c, OWNER)
    resp = await c.delete("/api/telegram/link", headers=auth_header(OWNER))
    assert resp.status_code == 204 and not await linked(c, OWNER)
    await hook(c, 800, f"/start {pending}")
    assert fake.texts(800)[-1].startswith("Ссылка устарела") and not await linked(c, OWNER)
    assert (await c.delete("/api/telegram/link")).status_code == 401


async def test_status_command(env, monkeypatch: pytest.MonkeyPatch) -> None:
    c, url, rid, fake = env
    now = datetime(2026, 7, 10, 1, tzinfo=UTC)  # 9 июля у подопечного
    local_tz = ZoneInfo("America/New_York")
    monkeypatch.setattr("app.api.telegram.utcnow", lambda: now)
    await hook(c, 900, f"/start {await link_token(c, OWNER)}")
    await sql(
        url,
        "update care_recipients set last_seen_at = :seen, timezone = :tz where id = :r",
        seen=now - timedelta(minutes=12),
        tz=local_tz.key,
        r=rid,
    )
    reminder = (
        await sql(
            url,
            "insert into reminders (recipient_id, kind, title, times, created_by) "
            "values (:r, 'medication', 'Эналаприл', array['08:00'], :u) returning id",
            r=rid,
            u=OWNER,
        )
    )[0][0]
    midnight = datetime.combine(now.astimezone(local_tz).date(), datetime.min.time(), local_tz)
    for minutes, status in (
        (-1, "confirmed"),
        (1, "confirmed"),
        (2, "confirmed"),
        (3, "missed"),
        (4, "pending"),
    ):
        await sql(
            url,
            "insert into reminder_events (reminder_id, recipient_id, scheduled_for, status) "
            "values (:m, :r, :t, :s)",
            m=reminder,
            r=rid,
            t=midnight + timedelta(minutes=minutes),
            s=status,
        )
    snapshot = (
        "insert into index_snapshots (recipient_id, day, value, domains, metrics_used, baseline_ready) "
        "values (:r, :d, :v, '{}', '{}', true)"
    )
    yesterday = midnight.date() - timedelta(days=1)
    await sql(url, snapshot, r=rid, d=yesterday, v=91.6)
    await sql(url, snapshot, r=rid, d=yesterday - timedelta(days=28), v=97.2)
    await hook(c, 900, "/status")
    assert fake.texts(900)[-1] == (
        "👤 Апа\n"
        "Последний раз в приложении: 12 мин назад\n"
        "Лекарства сегодня: ✓ 2 / ✗ 1\n"
        "Индекс «Эс»: 92, на 6 ниже, чем 4 недели назад"
    )


async def test_status_for_new_recipient_and_without_recipients(env) -> None:
    c, url, _, fake = env
    await hook(c, 901, f"/start {await link_token(c, MEMBER)}")
    await hook(c, 901, "/status")
    assert fake.texts(901)[-1] == (
        "👤 Апа\n"
        "Последний раз в приложении: ещё не было\n"
        "Лекарства сегодня: не назначены\n"
        "Индекс «Эс»: собираем личную норму"
    )
    await sql(url, "delete from care_circle_members where user_id = :u", u=MEMBER)
    await hook(c, 901, "/where")
    assert fake.texts(901)[-1].startswith("У вас пока нет подопечных")


async def test_where_and_report_commands(env) -> None:
    c, url, rid, fake = env
    await hook(c, 902, f"/start {await link_token(c, OWNER)}")
    await hook(c, 902, "/where")
    assert fake.texts(902)[-1] == "📍 Апа: местоположение ещё не передавалось."
    assert fake.locations == []
    await sql(
        url,
        "insert into location_pings (recipient_id, lat, lng, accuracy_m, created_at) "
        "values (:r, 42.1, 74.1, 50, now() - interval '2 hours'), "
        "(:r, 42.87, 74.59, 18.4, now() - interval '5 minutes')",
        r=rid,
    )
    await hook(c, 902, "/where@EsKgBot")
    assert fake.texts(902)[-1] == "📍 Апа: обновлено 5 мин назад (точность ≈18 м)"
    assert fake.locations == [(902, 42.87, 74.59, pytest.approx(18.4))]
    await hook(c, 902, "/report")
    assert fake.texts(902)[-1].startswith("📄 PDF-отчёт для врача появится")
    assert "https://es.example.app/family" in fake.texts(902)[-1]


async def test_status_and_where_do_not_show_another_circle(env) -> None:
    c, url, _, fake = env
    foreign_rid, _ = await device_for(c, uuid.uuid4())
    await sql(url, "update care_recipients set display_name = 'Другой круг' where id = :r", r=foreign_rid)
    await sql(
        url, "insert into location_pings (recipient_id, lat, lng) values (:r, 42.1, 74.1)", r=foreign_rid
    )
    await hook(c, 909, f"/start {await link_token(c, OWNER)}")
    await hook(c, 909, "/status")
    assert fake.texts(909)[-1].startswith("👤 Апа\n") and "Другой круг" not in fake.texts(909)[-1]
    await hook(c, 909, "/where")
    assert fake.texts(909)[-1] == "📍 Апа: местоположение ещё не передавалось."
    assert fake.locations == []


async def test_help_and_group_messages(env) -> None:
    c, _, _, fake = env
    await hook(c, 903, "что умеешь?")
    await hook(c, 903, "/unknown")
    assert len(fake.texts(903)) == 2 and all(t.startswith("Команды:") for t in fake.texts(903))
    await hook(c, -100, "просто сообщение в группе", chat_type="group")
    assert fake.texts(-100) == []
    await hook(c, -100, "/help@EsKgBot", chat_type="group")
    assert fake.texts(-100)[-1].startswith("Команды:")


async def test_shared_chat_cannot_consume_token_or_receive_notifications(env) -> None:
    c, url, rid, fake = env
    await sql(url, "insert into telegram_links (user_id, chat_id) values (:u, -100)", u=MEMBER)
    assert not await linked(c, MEMBER)
    token = await link_token(c, OWNER)
    await hook(c, -100, f"/start {token}", chat_type="group")
    await hook(c, -100, "/status", chat_type="group")
    assert fake.texts(-100) == [BOT["ru"]["private_only"]] * 2

    engine = create_engine(make_settings(DATABASE_URL=url))
    try:
        async with create_sessionmaker(engine)() as session:
            assert await deliver(session, fake, [Outgoing(uuid.UUID(rid), "checkin_missed")]) == 0
    finally:
        await engine.dispose()
    await hook(c, 908, f"/start {token}")
    assert await linked(c, OWNER)


async def test_webhook_survives_handler_error(env, monkeypatch: pytest.MonkeyPatch) -> None:
    c, _, _, fake = env

    async def boom(*args: object, **kwargs: object) -> None:
        raise RuntimeError("db down")

    monkeypatch.setattr(telegram_bot, "handle_update", boom)
    await hook(c, 904, "/status")
    assert fake.texts(904) == ["Не получилось выполнить команду. Попробуйте ещё раз чуть позже."]


async def test_deliver_sends_location_and_delay_note(env) -> None:
    c, url, rid, fake = env
    await hook(c, 905, f"/start {await link_token(c, OWNER)}")
    fake.sent.clear()
    engine = create_engine(make_settings(DATABASE_URL=url))
    async with create_sessionmaker(engine)() as session:
        sent = await deliver(
            session,
            fake,
            [
                Outgoing(
                    uuid.UUID(rid),
                    "geofence_exit",
                    {"dist": 950},
                    location=(42.9, 74.6, 20.0),
                    delayed=True,
                )
            ],
        )
    await engine.dispose()
    assert sent == 1
    assert fake.sent == [
        (905, "⚠️ Апа: выход за безопасную зону, ≈950 м от дома.\n(отправлено с задержкой: нет интернета)")
    ]
    assert fake.locations == [(905, 42.9, 74.6, 20.0)]


async def test_deliver_counts_text_when_location_fails(env) -> None:
    c, url, rid, fake = env
    await hook(c, 906, f"/start {await link_token(c, OWNER)}")
    alert = (
        await sql(
            url,
            "insert into alerts (recipient_id, kind, severity) "
            "values (:r, 'geofence_exit', 'warning') returning id",
            r=rid,
        )
    )[0][0]

    async def no_location(*args: object) -> None:
        raise RuntimeError("sendLocation failed")

    fake.send_location = no_location  # type: ignore[method-assign]
    engine = create_engine(make_settings(DATABASE_URL=url))
    async with create_sessionmaker(engine)() as session:
        sent = await deliver(
            session,
            fake,
            [
                Outgoing(
                    uuid.UUID(rid),
                    "geofence_exit",
                    {"dist": 950},
                    alert_id=alert,
                    location=(42.9, 74.6, None),
                )
            ],
        )
    await engine.dispose()
    assert sent == 1 and fake.texts(906)[-1].startswith("⚠️ Апа")
    rows = await sql(url, "select telegram_sent_at is not null from alerts")
    assert rows == [(True,)]
