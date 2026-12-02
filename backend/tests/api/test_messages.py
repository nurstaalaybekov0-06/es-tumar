"""Задача 4.6: сообщение дня и голосовые открытки (ТЗ 8.18.1, 8.18.2, 10.3, 10.6)."""

from __future__ import annotations

import io
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import httpx
import pytest
from PIL import Image

from app.api.family import messages as messages_api
from app.main import create_app
from app.ratelimit import limiter
from app.services import media
from app.services.messages import DAY_NOTE_VOICE_SECONDS, POSTCARD_VOICE_SECONDS, end_of_local_day
from tests.api.conftest import client_for
from tests.api.test_recipients import MEMBER, OWNER, STRANGER, FakeStorage, add_member, sql
from tests.api.test_sessions import device_for
from tests.auth import auth_header, verifier
from tests.conftest import make_settings
from tests.test_media import needs_ffmpeg, wav

BISHKEK = ZoneInfo("Asia/Bishkek")
H = auth_header(OWNER)


def jpeg() -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (64, 48), "red").save(out, "JPEG")
    return out.getvalue()


@pytest.fixture
async def env(clean_db: str) -> AsyncIterator[tuple[httpx.AsyncClient, str, FakeStorage]]:
    limiter.reset()
    app = create_app(make_settings(DATABASE_URL=clean_db))
    app.state.token_verifier = verifier()
    app.state.storage = storage = FakeStorage()
    async with app.router.lifespan_context(app), client_for(app) as c:
        yield c, clean_db, storage


async def note(
    c: httpx.AsyncClient, rid: str, text: str = "Бүгүн саат 15:00дө Айпери келет", **data: str
) -> httpx.Response:
    return await c.post(f"/api/recipients/{rid}/messages", headers=H, data={"text": text, **data})


async def insert(url: str, rid: str, kind: str, text: str, show_from: datetime, **cols: object) -> str:
    names = "".join(f", {k}" for k in cols)
    values = "".join(f", :{k}" for k in cols)
    rows = await sql(
        url,
        f"insert into family_messages (recipient_id, author, kind, text, show_from, created_at{names}) "
        f"values (:r, :a, :k, :t, :f, :f{values}) returning id",
        r=rid,
        a=OWNER,
        k=kind,
        t=text,
        f=show_from,
        **cols,
    )
    return str(rows[0][0])


def test_end_of_local_day_uses_recipient_timezone() -> None:
    late = datetime(2026, 12, 1, 19, 30, tzinfo=UTC)  # уже 2 декабря, 01:30 в Бишкеке
    assert end_of_local_day(late, "Asia/Bishkek") == datetime(2026, 12, 3, 0, 0, tzinfo=BISHKEK)
    assert end_of_local_day(late, "Europe/Moscow") == datetime(
        2026, 12, 2, 0, 0, tzinfo=ZoneInfo("Europe/Moscow")
    )


async def test_day_note_defaults_until_end_of_local_day_and_lists_with_author(env, monkeypatch) -> None:
    c, _, _ = env
    now = datetime(2026, 12, 2, 4, 0, tzinfo=UTC)  # 10:00 в Бишкеке
    clock = [now]
    monkeypatch.setattr(messages_api, "_now", lambda: clock[0])
    me = (await c.get("/api/me", headers=H)).json()
    rid = (await device_for(c, OWNER))[0]

    created = await note(c, rid, "  Сегодня пенсию принесут домой  ")
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["kind"] == "day_note" and body["text"] == "Сегодня пенсию принесут домой"
    assert datetime.fromisoformat(body["show_until"]) == datetime(2026, 12, 3, 0, 0, tzinfo=BISHKEK)
    assert body["active"] is True and body["played_at"] is None and body["voice_url"] is None
    assert body["author_name"] == me["full_name"]

    clock[0] = now + timedelta(minutes=1)
    until = (now + timedelta(days=3)).isoformat()
    second = (await note(c, rid, "Нурлан Ошко кетти, ишемби күнү келет", show_until=until)).json()
    assert datetime.fromisoformat(second["show_until"]) == now + timedelta(days=3)
    listed = (await c.get(f"/api/recipients/{rid}/messages", headers=H)).json()
    assert [m["id"] for m in listed] == [second["id"], body["id"]]


@pytest.mark.parametrize(
    ("data", "code"),
    [
        ({"text": ""}, "TEXT_REQUIRED"),
        ({"text": "   "}, "TEXT_REQUIRED"),
        ({"text": "ж" * 141}, "TEXT_TOO_LONG"),
        ({"text": "a\x00b"}, "INVALID_TEXT"),
        ({"text": "ок", "show_until": "2020-01-01T00:00:00+06:00"}, "INVALID_SHOW_UNTIL"),
        ({"text": "ок", "show_until": "2099-01-01T00:00:00+06:00"}, "INVALID_SHOW_UNTIL"),
        ({"text": "ок", "show_until": "2026-12-05T00:00:00"}, "TIMEZONE_REQUIRED"),
        ({"kind": "postcard", "text": "Сагындык!"}, "VOICE_REQUIRED"),
        ({"kind": "postcard", "text": "ж" * 301}, "TEXT_TOO_LONG"),
    ],
)
async def test_create_validation(env, monkeypatch, data: dict[str, str], code: str) -> None:
    c, _, storage = env
    monkeypatch.setattr(messages_api, "_now", lambda: datetime(2026, 12, 2, 4, 0, tzinfo=UTC))
    rid = (await device_for(c, OWNER))[0]
    result = await c.post(f"/api/recipients/{rid}/messages", headers=H, data=data)
    assert result.status_code == 422 and result.json()["code"] == code, result.text
    assert storage.objects == {}


async def test_day_note_photo_is_rejected(env) -> None:
    c, _, storage = env
    rid = (await device_for(c, OWNER))[0]
    files = {"photo": ("p.jpg", jpeg(), "image/jpeg")}
    result = await c.post(f"/api/recipients/{rid}/messages", headers=H, data={"text": "ок"}, files=files)
    assert result.status_code == 422 and result.json()["code"] == "PHOTO_ONLY_FOR_POSTCARD"
    assert storage.objects == {}


async def test_circle_members_only_and_delete_removes_files(env) -> None:
    c, url, storage = env
    rid = (await device_for(c, OWNER))[0]
    await add_member(url, rid, MEMBER)
    created = (
        await c.post(f"/api/recipients/{rid}/messages", headers=auth_header(MEMBER), data={"text": "ок"})
    ).json()
    stranger = auth_header(STRANGER)
    assert (await c.get(f"/api/recipients/{rid}/messages", headers=stranger)).status_code == 404
    assert (
        await c.post(f"/api/recipients/{rid}/messages", headers=stranger, data={"text": "x"})
    ).status_code == 404
    assert (await c.delete(f"/api/messages/{created['id']}", headers=stranger)).status_code == 404
    storage.objects["recipients/x/messages/a.m4a"] = (b"", "audio/mp4")
    await sql(
        url,
        "update family_messages set voice_path = 'recipients/x/messages/a.m4a' where id = :i",
        i=created["id"],
    )
    assert (await c.delete(f"/api/messages/{created['id']}", headers=H)).status_code == 204
    assert storage.objects == {}
    assert await sql(url, "select count(*) from family_messages") == [(0,)]
    assert (await c.delete(f"/api/messages/{created['id']}", headers=H)).status_code == 404


async def test_device_sees_three_fresh_notes_and_unplayed_postcards(env) -> None:
    c, url, _ = env
    rid, device = await device_for(c, OWNER)
    now = datetime.now(UTC)
    until = now + timedelta(hours=5)
    ids = [
        await insert(url, rid, "day_note", f"n{i}", now - timedelta(minutes=50 - i), show_until=until)
        for i in range(4)
    ]
    await insert(
        url, rid, "day_note", "старое", now - timedelta(days=1), show_until=now - timedelta(minutes=1)
    )
    await insert(url, rid, "day_note", "завтра", now + timedelta(hours=1), show_until=until)
    card = await insert(url, rid, "postcard", "письмо", now - timedelta(hours=2))
    heard = await insert(url, rid, "postcard", "слышали", now - timedelta(hours=3), played_at=now)

    me = (await c.get("/api/device/me", headers=device)).json()
    assert [m["id"] for m in me["messages"]] == [ids[3], ids[2], ids[1], card]
    assert me["messages"][0]["text"] == "n3" and me["messages"][-1]["kind"] == "postcard"

    family = {m["id"]: m for m in (await c.get(f"/api/recipients/{rid}/messages", headers=H)).json()}
    assert family[ids[0]]["active"] is True  # активно, просто не влезло в три карточки
    assert family[heard]["active"] is False and family[heard]["played_at"]


async def test_played_is_idempotent_and_scoped_to_device(env) -> None:
    c, url, _ = env
    rid, device = await device_for(c, OWNER)
    other_rid, other = await device_for(c, OWNER)
    now = datetime.now(UTC)
    card = await insert(url, rid, "postcard", "письмо", now - timedelta(minutes=5))
    assert (await c.post(f"/api/device/messages/{card}/played", headers=other)).status_code == 404
    assert (await c.post(f"/api/device/messages/{uuid.uuid4()}/played", headers=device)).status_code == 404
    first = await c.post(f"/api/device/messages/{card}/played", headers=device)
    assert first.status_code == 200, first.text
    again = await c.post(f"/api/device/messages/{card}/played", headers=device)
    assert again.json()["played_at"] == first.json()["played_at"]
    assert (await c.get("/api/device/me", headers=device)).json()["messages"] == []
    listed = (await c.get(f"/api/recipients/{rid}/messages", headers=H)).json()
    assert listed[0]["played_at"] == first.json()["played_at"]
    assert other_rid != rid


async def test_voice_without_processor_is_503_and_nothing_saved(env, monkeypatch) -> None:
    c, url, storage = env
    rid = (await device_for(c, OWNER))[0]
    monkeypatch.setattr(media, "FFPROBE", None)
    files = {"voice": ("v.wav", wav(1), "audio/wav")}
    result = await c.post(f"/api/recipients/{rid}/messages", headers=H, data={"text": "ок"}, files=files)
    assert result.status_code == 503 and result.json()["code"] == "MEDIA_UNAVAILABLE"
    assert storage.objects == {} and await sql(url, "select count(*) from family_messages") == [(0,)]


async def test_storage_failure_saves_nothing(env) -> None:
    c, url, storage = env
    rid = (await device_for(c, OWNER))[0]
    storage.fail = True
    files = {"voice": ("v.wav", wav(1), "audio/wav"), "photo": ("p.jpg", jpeg(), "image/jpeg")}
    result = await c.post(
        f"/api/recipients/{rid}/messages", headers=H, data={"kind": "postcard"}, files=files
    )
    assert result.status_code in (503,), result.text
    assert await sql(url, "select count(*) from family_messages") == [(0,)]


@needs_ffmpeg
async def test_voice_limits_by_kind_and_postcard_files(env) -> None:
    c, url, storage = env
    rid, device = await device_for(c, OWNER)
    path = f"/api/recipients/{rid}/messages"
    too_long_note = {"voice": ("v.wav", wav(DAY_NOTE_VOICE_SECONDS + 2), "audio/wav")}
    long = await c.post(path, headers=H, data={"text": "ок"}, files=too_long_note)
    assert long.status_code == 422 and long.json()["code"] == "VOICE_TOO_LONG"

    files = {
        "voice": ("v.wav", wav(DAY_NOTE_VOICE_SECONDS + 10), "audio/wav"),
        "photo": ("p.jpg", jpeg(), "image/jpeg"),
    }
    card = await c.post(path, headers=H, data={"kind": "postcard", "text": "Апа, сагындык!"}, files=files)
    assert card.status_code == 201, card.text
    body = card.json()
    assert body["show_until"] is None and body["voice_url"] and body["photo_url"]
    assert sorted(storage.objects) == [
        f"recipients/{rid}/messages/{body['id']}.jpg",
        f"recipients/{rid}/messages/{body['id']}.m4a",
    ]
    me = (await c.get("/api/device/me", headers=device)).json()
    assert me["messages"][0]["voice_url"] and me["messages"][0]["photo_url"]

    over = {"voice": ("v.wav", wav(POSTCARD_VOICE_SECONDS + 2), "audio/wav")}
    result = await c.post(path, headers=H, data={"kind": "postcard"}, files=over)
    assert result.status_code == 422 and result.json()["code"] == "VOICE_TOO_LONG"
    assert await sql(url, "select count(*) from family_messages") == [(1,)]
