"""Напоминания в кабинете семьи (ТЗ 8.7.1, 8.7.5, 10.3)."""

from __future__ import annotations

import asyncio
import io
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import httpx
import pytest
from PIL import Image
from pydantic import ValidationError

from app.api.family import reminders as reminders_api
from app.main import create_app
from app.models import Reminder
from app.ratelimit import limiter
from app.schemas.reminders import ReminderCreate, ReminderPatch
from app.services import media
from app.services.reminders import ensure_events, planned_times
from app.services.storage import StorageError, create_storage
from tests.api.conftest import client_for
from tests.api.test_devices import new_recipient
from tests.api.test_recipients import MEMBER, OWNER, STRANGER, FakeStorage, add_member, sql
from tests.auth import auth_header, verifier
from tests.conftest import make_settings
from tests.test_media import jpeg_with_exif, needs_ffmpeg, wav

BISHKEK = ZoneInfo("Asia/Bishkek")
TUESDAY_10 = datetime(2026, 12, 1, 10, 0, tzinfo=BISHKEK)  # вторник, ISO 2
H = auth_header(OWNER)
PILLS = {
    "kind": "medication",
    "title": "Утренние таблетки",
    "times": ["20:00", "08:00"],
    "dose_note": "1 белая",
}


def local(day: int, hhmm: str) -> datetime:
    return datetime.combine(
        TUESDAY_10.date() + timedelta(days=day), datetime.strptime(hhmm, "%H:%M").time(), BISHKEK
    )


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> list[datetime]:
    now = [TUESDAY_10]
    monkeypatch.setattr(reminders_api, "_now", lambda: now[0])
    return now


@pytest.fixture
async def env(
    clean_db: str, clock: list[datetime]
) -> AsyncIterator[tuple[httpx.AsyncClient, str, FakeStorage]]:
    limiter.reset()
    app = create_app(make_settings(DATABASE_URL=clean_db))
    app.state.token_verifier = verifier()
    app.state.storage = storage = FakeStorage()
    async with app.router.lifespan_context(app), client_for(app) as c:
        yield c, clean_db, storage


async def create(c: httpx.AsyncClient, rid: str, **over: object) -> httpx.Response:
    return await c.post(f"/api/recipients/{rid}/reminders", headers=H, json={**PILLS, **over})


async def event_times(url: str, reminder_id: str) -> list[tuple[datetime, str]]:
    rows = await sql(
        url,
        "select scheduled_for, status from reminder_events where reminder_id = :r order by 1",
        r=reminder_id,
    )
    return [(at.astimezone(BISHKEK), status) for at, status in rows]


# --- плановое время (чистая функция) --------------------------------------------------------------


def test_planned_times_today_and_tomorrow_without_past() -> None:
    all_days = [1, 2, 3, 4, 5, 6, 7]
    assert planned_times(["08:00", "20:00"], all_days, "Asia/Bishkek", TUESDAY_10) == [
        local(0, "20:00"),
        local(1, "08:00"),
        local(1, "20:00"),
    ]
    assert (
        planned_times(["10:00"], all_days, "Asia/Bishkek", TUESDAY_10)[0] == TUESDAY_10
    )  # ровно сейчас — не прошло
    assert planned_times(["08:00", "20:00"], [3], "Asia/Bishkek", TUESDAY_10) == [
        local(1, "08:00"),
        local(1, "20:00"),
    ]
    assert planned_times(["08:00"], [2], "Asia/Bishkek", TUESDAY_10) == []


def test_planned_times_use_recipient_timezone() -> None:
    # 23:30 по UTC — в Бишкеке уже среда, 05:30.
    now = datetime(2026, 12, 1, 23, 30, tzinfo=UTC)
    assert planned_times(["06:00"], [3], "Asia/Bishkek", now) == [datetime(2026, 12, 2, 6, 0, tzinfo=BISHKEK)]


def test_planned_times_skip_nonexistent_wall_time_and_do_not_repeat_folds() -> None:
    zone = ZoneInfo("America/New_York")
    spring = datetime(2026, 3, 8, 1, 0, tzinfo=zone)
    assert planned_times(["02:30"], [7], zone.key, spring) == []
    fall = datetime(2026, 11, 1, 0, 0, tzinfo=zone)
    [event] = planned_times(["01:30"], [7], zone.key, fall)
    assert event.astimezone(UTC) == datetime(2026, 11, 1, 5, 30, tzinfo=UTC)
    after_event = datetime(2026, 11, 1, 1, 0, tzinfo=zone, fold=1)
    assert planned_times(["01:30"], [7], zone.key, after_event) == []


@pytest.mark.parametrize(
    "invalid",
    [
        {"times": ["08:0١"]},
        {"times": ["08:00\n"]},
        {"days_of_week": [True]},
        {"days_of_week": ["1"]},
        {"escalate_after_min": 10.0},
        {"title": "а" * 81},
        {"dose_note": "а" * 141},
        {"drugs": [{"name": "а" * 81}]},
        {"drugs": [{"name": "A", "dose": "а" * 41}]},
    ],
)
def test_reminder_validates_strict_times_numbers_and_text_limits(invalid: dict) -> None:
    with pytest.raises(ValidationError):
        ReminderCreate.model_validate({**PILLS, **invalid})
    with pytest.raises(ValidationError):
        ReminderPatch.model_validate(invalid)


@pytest.mark.parametrize("field", ReminderPatch.model_fields.keys() - {"dose_note"})
def test_patch_rejects_explicit_null_for_required_values(field: str) -> None:
    assert ReminderPatch.model_validate({}).model_dump(exclude_unset=True) == {}
    assert ReminderPatch(dose_note=None).model_dump(exclude_unset=True) == {"dose_note": None}
    with pytest.raises(ValidationError):
        ReminderPatch.model_validate({field: None})


@pytest.mark.parametrize(
    "media_route,limit", [("photo", media.PHOTO_MAX_BYTES), ("voice", media.VOICE_MAX_BYTES)]
)
async def test_multipart_rejects_oversize_without_trusting_content_length(
    media_route: str, limit: int
) -> None:
    app = create_app(make_settings())
    path = f"/api/reminders/{uuid.uuid4()}/{media_route}"
    content_type = "multipart/form-data; boundary=es"
    body_reads = 0

    async def stream() -> AsyncIterator[bytes]:
        nonlocal body_reads
        body_reads += 1
        yield b'--es\r\nContent-Disposition: form-data; name="file"; filename="file"\r\n\r\n'
        chunk_size = 128 * 1024
        for _ in range(limit // chunk_size + 1):
            yield b"x" * chunk_size
        pytest.fail("server read the multipart request beyond its limit")

    async with client_for(app) as c:
        resp = await c.post(
            path,
            content=stream(),
            headers={"content-type": content_type, "content-length": str(limit * 2)},
        )
        assert resp.status_code == 413 and body_reads == 0
        for declared in ({}, {"content-length": "100"}):
            resp = await c.post(path, content=stream(), headers={"content-type": content_type, **declared})
            assert resp.status_code == 413, resp.text
        assert body_reads == 2


# --- CRUD -----------------------------------------------------------------------------------------


async def test_create_list_and_events_skip_past_time(env) -> None:
    c, url, _ = env
    rid = await new_recipient(c, OWNER)
    resp = await create(c, rid, drugs=[{"name": "Амлодипин", "dose": "5 мг"}])
    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body["times"] == ["08:00", "20:00"] and body["days_of_week"] == [1, 2, 3, 4, 5, 6, 7]
    assert body["requires_confirmation"] is True and body["escalate_after_min"] == 30
    assert body["photo_url"] is None and body["voice_url"] is None
    # Добавлено в 10:00: сегодняшние 08:00 не создаются — иначе сразу «пропущено» (ТЗ 8.7.3).
    assert await event_times(url, body["id"]) == [
        (local(0, "20:00"), "pending"),
        (local(1, "08:00"), "pending"),
        (local(1, "20:00"), "pending"),
    ]
    water = await create(c, rid, kind="water", title="Вода", times=["12:00"], dose_note=None)
    assert water.json()["requires_confirmation"] is False  # по умолчанию «да» только для лекарств
    listed = await c.get(f"/api/recipients/{rid}/reminders", headers=H)
    assert [r["title"] for r in listed.json()] == ["Утренние таблетки", "Вода"]


@pytest.mark.parametrize(
    "over",
    [
        {"times": ["24:00"]},
        {"times": ["8:00"]},
        {"times": []},
        {"days_of_week": [0]},
        {"days_of_week": [8]},
        {"days_of_week": []},
        {"kind": "meal", "drugs": [{"name": "Аспирин"}]},
        {"escalate_after_min": 9},
        {"escalate_after_min": 181},
        {"title": ""},
        {"kind": "pills"},
        {"color": "red"},
    ],
)
async def test_create_validation(env, over: dict) -> None:
    c, _, _ = env
    rid = await new_recipient(c, OWNER)
    assert (await create(c, rid, **over)).status_code == 422


async def test_patch_regenerates_only_future_pending(env, clock: list[datetime]) -> None:
    c, url, _ = env
    rid = await new_recipient(c, OWNER)
    reminder = (await create(c, rid, times=["20:00"])).json()
    await sql(
        url, "update reminder_events set status = 'notified' where scheduled_for = :t", t=local(0, "20:00")
    )
    clock[0] = local(0, "21:00")
    path = f"/api/reminders/{reminder['id']}"
    resp = await c.patch(path, headers=H, json={"times": ["09:00", "21:30"]})
    assert resp.status_code == 200, resp.text
    assert await event_times(url, reminder["id"]) == [
        (local(0, "20:00"), "notified"),  # прошедшее событие с исходом не трогаем
        (local(0, "21:30"), "pending"),
        (local(1, "09:00"), "pending"),
        (local(1, "21:30"), "pending"),
    ]
    ids = await sql(url, "select id from reminder_events order by id")
    assert (await c.patch(path, headers=H, json={"title": "Вечерние", "dose_note": None})).status_code == 200
    assert (
        await sql(url, "select id from reminder_events order by id") == ids
    )  # без смены расписания — те же события
    off = await c.patch(path, headers=H, json={"active": False})
    assert off.json()["active"] is False
    assert await event_times(url, reminder["id"]) == [(local(0, "20:00"), "notified")]


async def test_patch_rules(env) -> None:
    c, _, _ = env
    rid = await new_recipient(c, OWNER)
    reminder = (await create(c, rid, drugs=[{"name": "Амлодипин"}])).json()
    path = f"/api/reminders/{reminder['id']}"
    bad = await c.patch(path, headers=H, json={"kind": "meal"})
    assert bad.status_code == 422 and bad.json()["code"] == "DRUGS_ONLY_FOR_MEDICATION"
    ok = await c.patch(path, headers=H, json={"kind": "meal", "drugs": []})
    assert ok.status_code == 200 and ok.json()["drugs"] == []
    assert (await c.patch(path, headers=H, json={"times": None})).status_code == 422
    assert (await c.patch(path, headers=H, json={"escalate_after_min": 200})).status_code == 422


async def test_parallel_schedule_patches_leave_inactive_reminder_without_events(env) -> None:
    c, url, _ = env
    rid = await new_recipient(c, OWNER)
    reminder = (await create(c, rid, times=["18:00"])).json()
    path = f"/api/reminders/{reminder['id']}"
    updates = await asyncio.gather(
        c.patch(path, headers=H, json={"times": ["11:00"]}),
        c.patch(path, headers=H, json={"active": False}),
    )
    assert [resp.status_code for resp in updates] == [200, 200]
    [current] = (await c.get(f"/api/recipients/{rid}/reminders", headers=H)).json()
    assert not current["active"] and current["times"] == ["11:00"]
    assert await event_times(url, reminder["id"]) == []


async def test_scheduler_refreshes_stale_reminder_and_preserves_existing_event(env) -> None:
    c, url, _ = env
    rid = await new_recipient(c, OWNER)
    reminder = (await create(c, rid, times=["18:00"])).json()
    sessionmaker = c._transport.app.state.sessionmaker  # type: ignore[attr-defined]
    async with sessionmaker() as session:
        stale = await session.get(Reminder, uuid.UUID(reminder["id"]))
        assert stale is not None
        updated = await c.patch(f"/api/reminders/{reminder['id']}", headers=H, json={"times": ["11:00"]})
        assert updated.status_code == 200
        await sql(
            url,
            "update reminder_events set status = 'confirmed' where scheduled_for = :at",
            at=local(0, "11:00"),
        )
        await ensure_events(session, stale, TUESDAY_10)
        await ensure_events(session, stale, TUESDAY_10)
        await session.commit()
    assert await event_times(url, reminder["id"]) == [
        (local(0, "11:00"), "confirmed"),
        (local(1, "11:00"), "pending"),
    ]


async def test_delete_removes_events_and_files(env) -> None:
    c, url, storage = env
    rid = await new_recipient(c, OWNER)
    reminder = (await create(c, rid)).json()
    files = {"file": ("p.jpg", jpeg_with_exif((200, 100)), "image/jpeg")}
    photo = (await c.post(f"/api/reminders/{reminder['id']}/photo", headers=H, files=files)).json()
    assert photo["photo_url"]
    assert (await c.delete(f"/api/reminders/{reminder['id']}", headers=H)).status_code == 204
    assert await sql(url, "select count(*) from reminder_events") == [(0,)]
    assert storage.objects == {}


async def test_circle_members_only(env) -> None:
    c, url, _ = env
    rid = await new_recipient(c, OWNER)
    reminder = (await create(c, rid)).json()
    event = (await sql(url, "select id from reminder_events limit 1"))[0][0]
    stranger = auth_header(STRANGER)
    files = {"file": ("p.jpg", jpeg_with_exif((20, 20)), "image/jpeg")}
    for method, path, kwargs in [
        ("GET", f"/api/recipients/{rid}/reminders", {}),
        ("POST", f"/api/recipients/{rid}/reminders", {"json": PILLS}),
        ("PATCH", f"/api/reminders/{reminder['id']}", {"json": {"title": "x"}}),
        ("DELETE", f"/api/reminders/{reminder['id']}", {}),
        ("POST", f"/api/reminders/{reminder['id']}/photo", {"files": files}),
        (
            "POST",
            f"/api/reminders/{reminder['id']}/voice",
            {"files": {"file": ("v.wav", wav(1), "audio/wav")}},
        ),
        ("GET", f"/api/recipients/{rid}/reminder-events", {}),
        ("POST", f"/api/reminder-events/{event}/confirm", {}),
        ("PATCH", f"/api/reminders/{uuid.uuid4()}", {"json": {"title": "x"}}),
    ]:
        resp = await c.request(method, path, headers=stranger, **kwargs)
        assert resp.status_code == 404, (method, path, resp.status_code)
    await add_member(url, rid, MEMBER)
    member = await c.post(f"/api/recipients/{rid}/reminders", headers=auth_header(MEMBER), json=PILLS)
    assert member.status_code == 201  # любой участник круга


# --- фото и голос --------------------------------------------------------------------------------


async def test_photo_processed_and_replaced(env) -> None:
    c, _, storage = env
    rid = await new_recipient(c, OWNER)
    reminder = (await create(c, rid)).json()
    path = f"/api/reminders/{reminder['id']}/photo"
    first = await c.post(path, headers=H, files={"file": ("p.jpg", jpeg_with_exif(), "image/jpeg")})
    assert first.status_code == 200, first.text
    [(stored, (data, mime))] = storage.objects.items()
    assert (
        stored.startswith(f"recipients/{rid}/reminders/") and stored.endswith(".jpg") and mime == "image/jpeg"
    )
    image = Image.open(io.BytesIO(data))
    assert max(image.size) == 1280 and not image.getexif()  # без EXIF: ни геометки, ни модели телефона
    assert first.json()["photo_url"] == f"https://storage.test/{stored}?token=t"
    png = io.BytesIO()
    Image.new("RGB", (50, 50)).save(png, "PNG")
    second = await c.post(path, headers=H, files={"file": ("q.png", png.getvalue(), "image/png")})
    assert second.status_code == 200
    assert stored not in storage.objects and len(storage.objects) == 1  # старое фото удалено


async def test_photo_rejects_bad_files(env) -> None:
    c, _, _ = env
    rid = await new_recipient(c, OWNER)
    reminder = (await create(c, rid)).json()
    path = f"/api/reminders/{reminder['id']}/photo"
    bad = await c.post(path, headers=H, files={"file": ("p.jpg", b"<svg/>", "image/jpeg")})
    assert bad.status_code == 422 and bad.json()["code"] == "INVALID_IMAGE"
    spoofed = await c.post(path, headers=H, files={"file": ("q.png", jpeg_with_exif((50, 50)), "image/png")})
    assert spoofed.status_code == 422 and spoofed.json()["code"] == "INVALID_IMAGE"
    big = b"\xff\xd8" + b"\0" * media.PHOTO_MAX_BYTES
    assert (await c.post(path, headers=H, files={"file": ("p.jpg", big, "image/jpeg")})).status_code == 413


async def test_upload_without_storage_is_503(env) -> None:
    c, _, _ = env
    rid = await new_recipient(c, OWNER)
    reminder = (await create(c, rid)).json()
    c._transport.app.state.storage = create_storage("", "", "es-private")  # type: ignore[attr-defined]
    resp = await c.post(
        f"/api/reminders/{reminder['id']}/photo",
        headers=H,
        files={"file": ("p.jpg", jpeg_with_exif((9, 9)), "image/jpeg")},
    )
    assert resp.status_code == 503 and resp.json()["code"] == "STORAGE_UNAVAILABLE"
    listed = await c.get(f"/api/recipients/{rid}/reminders", headers=H)
    assert listed.status_code == 200 and listed.json()[0]["photo_url"] is None


async def test_failed_storage_calls_leave_the_current_file_and_allow_retry(env, monkeypatch) -> None:
    c, _, storage = env
    rid = await new_recipient(c, OWNER)
    reminder = (await create(c, rid)).json()
    paths = f"/api/reminders/{reminder['id']}"
    files = {"file": ("p.jpg", jpeg_with_exif((50, 50)), "image/jpeg")}
    first = await c.post(f"{paths}/photo", headers=H, files=files)
    assert first.status_code == 200
    [old_path] = storage.objects
    upload = storage.upload

    async def time_out_after_writing(path: str, data: bytes, mime: str) -> None:
        await upload(path, data, mime)
        raise StorageError("response lost")

    with monkeypatch.context() as patch:
        patch.setattr(storage, "upload", time_out_after_writing)
        failed = await c.post(f"{paths}/photo", headers=H, files=files)
        assert failed.status_code == 503
    assert list(storage.objects) == [old_path]
    listed = await c.get(f"/api/recipients/{rid}/reminders", headers=H)
    assert listed.json()[0]["photo_url"] == first.json()["photo_url"]
    storage.fail = True
    assert (await c.delete(paths, headers=H)).status_code == 503
    storage.fail = False
    assert (await c.delete(paths, headers=H)).status_code == 204
    assert storage.objects == {}


async def test_parallel_photo_replacement_leaves_one_present_object(env) -> None:
    c, _, storage = env
    rid = await new_recipient(c, OWNER)
    reminder = (await create(c, rid)).json()
    path = f"/api/reminders/{reminder['id']}/photo"
    files = {"file": ("p.jpg", jpeg_with_exif((200, 100)), "image/jpeg")}
    uploads = await asyncio.gather(*(c.post(path, headers=H, files=files) for _ in range(2)))
    assert [resp.status_code for resp in uploads] == [200, 200]
    [saved] = storage.objects
    listed = await c.get(f"/api/recipients/{rid}/reminders", headers=H)
    assert listed.json()[0]["photo_url"] == f"https://storage.test/{saved}?token=t"


async def test_voice_without_processor_is_503(env, monkeypatch) -> None:
    c, _, storage = env
    rid = await new_recipient(c, OWNER)
    reminder = (await create(c, rid)).json()
    monkeypatch.setattr(media, "FFPROBE", None)
    result = await c.post(
        f"/api/reminders/{reminder['id']}/voice", headers=H, files={"file": ("v.wav", wav(1), "audio/wav")}
    )
    assert result.status_code == 503 and result.json()["code"] == "MEDIA_UNAVAILABLE"
    assert storage.objects == {}


@needs_ffmpeg
async def test_voice_transcoded_and_limited(env) -> None:
    c, _, storage = env
    rid = await new_recipient(c, OWNER)
    reminder = (await create(c, rid)).json()
    path = f"/api/reminders/{reminder['id']}/voice"
    ok = await c.post(path, headers=H, files={"file": ("v.wav", wav(2), "audio/wav")})
    assert ok.status_code == 200, ok.text
    [(stored, (_, mime))] = storage.objects.items()
    assert stored.startswith(f"recipients/{rid}/voice/") and stored.endswith(".m4a") and mime == "audio/mp4"
    assert ok.json()["voice_url"]
    long = await c.post(
        path, headers=H, files={"file": ("v.wav", wav(media.VOICE_MAX_SECONDS + 3), "audio/wav")}
    )
    assert long.status_code == 422 and long.json()["code"] == "VOICE_TOO_LONG"


# --- события, «Отметить вручную», соблюдение режима ----------------------------------------------


async def test_events_confirm_and_adherence(env, clock: list[datetime]) -> None:
    c, url, _ = env
    rid = await new_recipient(c, OWNER)
    pills = (await create(c, rid, times=["20:00"])).json()
    water = (await create(c, rid, kind="water", title="Вода", times=["21:00"], dose_note=None)).json()
    # История: 3 подтверждено и 1 пропущено за неделю, ещё 1 пропущено 20 дней назад;
    # вода без подтверждения в соблюдение не входит.
    for days, status, rem in [
        (1, "confirmed", pills),
        (2, "confirmed", pills),
        (3, "confirmed", pills),
        (4, "missed", pills),
        (20, "missed", pills),
        (1, "missed", water),
        (5, "pending", pills),
        (6, "notified", pills),
        (7, "skipped", pills),
        (31, "missed", pills),
        (-1, "confirmed", pills),
    ]:
        await sql(
            url,
            "insert into reminder_events (reminder_id, recipient_id, scheduled_for, status)"
            " values (:r, :p, :t, :s)",
            r=rem["id"],
            p=rid,
            t=TUESDAY_10 - timedelta(days=days),
            s=status,
        )
    events = await c.get(f"/api/recipients/{rid}/reminder-events", headers=H)
    assert events.status_code == 200, events.text
    body = events.json()
    assert (body["adherence_7d"], body["adherence_30d"]) == (75, 60)
    assert len(body["events"]) == 9 + 2 + 2  # 14 дней назад — 2 дня вперёд
    assert body["events"][0]["title"] == "Утренние таблетки" and body["events"][0]["kind"] == "medication"

    missed = next(e for e in body["events"] if e["status"] == "missed" and e["kind"] == "medication")
    await sql(url, "update reminder_events set escalated_at = scheduled_for where id = :e", e=missed["id"])
    confirm = await c.post(f"/api/reminder-events/{missed['id']}/confirm", headers=H)
    assert confirm.status_code == 200, confirm.text
    assert confirm.json()["status"] == "confirmed" and confirm.json()["confirmed_by"] == "family"
    assert confirm.json()["late"] is True  # «отмечено с опозданием»
    clock[0] += timedelta(minutes=5)
    again = await c.post(f"/api/reminder-events/{missed['id']}/confirm", headers=H)
    first_at, again_at = (datetime.fromisoformat(r.json()["confirmed_at"]) for r in (confirm, again))
    assert again_at == first_at

    tomorrow = next(
        e for e in body["events"] if e["scheduled_for"].startswith("2026-12-02") and e["status"] == "pending"
    )
    early = await c.post(f"/api/reminder-events/{tomorrow['id']}/confirm", headers=H)
    assert early.status_code == 409 and early.json()["code"] == "EVENT_NOT_DUE"


@pytest.mark.parametrize(
    "query",
    [
        {"from": "2026-12-02T00:00:00+06:00", "to": "2026-12-01T00:00:00+06:00"},
        {"from": "2026-09-01T00:00:00+06:00", "to": "2026-12-01T00:00:00+06:00"},
        {"from": "2026-12-01T00:00:00", "to": "2026-12-02T00:00:00"},
    ],
)
async def test_events_range_validation(env, query: dict[str, str]) -> None:
    c, _, _ = env
    rid = await new_recipient(c, OWNER)
    assert (await c.get(f"/api/recipients/{rid}/reminder-events", headers=H, params=query)).status_code == 422
