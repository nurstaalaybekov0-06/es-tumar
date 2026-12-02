"""Задача 5.1: heartbeat с координатами, геозона, SOS, трек и демо-точка (ТЗ 8.9.1–8.9.2, 10.1, 10.6)."""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from math import pi

import httpx
import pytest

from app.main import create_app
from app.ratelimit import limiter
from app.services.geofence import EARTH_RADIUS_M, NIGHT_END, NIGHT_START
from tests.api.conftest import client_for
from tests.api.test_recipients import FakeStorage, add_member, sql
from tests.api.test_sessions import device_for
from tests.auth import auth_header, verifier
from tests.conftest import make_settings

OWNER = uuid.uuid4()
MEMBER = uuid.uuid4()
STRANGER = uuid.uuid4()
CHATS = {OWNER: 2001, MEMBER: 2002}
HOME = (42.8746, 74.5698)
M_PER_DEG = EARTH_RADIUS_M * pi / 180


def at(dist_m: float, accuracy: float | None = 20) -> dict:
    point: dict = {"lat": HOME[0] + dist_m / M_PER_DEG, "lng": HOME[1]}
    if accuracy is not None:
        point["accuracy"] = accuracy
    return point


class FakeTelegram:
    def __init__(self) -> None:
        self.sent: list[tuple[int, str]] = []
        self.locations: list[tuple[int, float, float, float | None]] = []

    def first(self, chat_id: int) -> str:
        """Первое сообщение в чат: тревога (за ней может идти сообщение о новом уровне сигналов)."""
        return next(text for chat, text in self.sent if chat == chat_id)

    async def send_message(self, chat_id: int, text: str) -> None:
        self.sent.append((chat_id, text))

    async def send_location(self, chat_id: int, lat: float, lng: float, accuracy: float | None) -> None:
        self.locations.append((chat_id, lat, lng, accuracy))


@dataclass
class Env:
    c: httpx.AsyncClient
    url: str
    rid: str
    device: dict[str, str]
    telegram: FakeTelegram

    async def beat(self, point: dict | None = None) -> dict:
        resp = await self.c.post("/api/device/heartbeat", headers=self.device, json=point or {})
        assert resp.status_code == 200, resp.text
        return resp.json()

    async def alerts(self) -> list[tuple[str, str, dict]]:
        rows = await sql(
            self.url,
            "select kind, severity, payload from alerts where recipient_id = :r order by created_at, kind",
            r=self.rid,
        )
        return [tuple(row) for row in rows]  # type: ignore[misc]

    async def state(self) -> tuple:
        return (
            await sql(
                self.url,
                "select geofence_state, outside_candidate_since, outside_candidate_count, "
                "last_lat, last_lng, last_accuracy_m from care_recipients where id = :r",
                r=self.rid,
            )
        )[0]

    async def start_exit(self, ago: timedelta = timedelta(minutes=2)) -> None:
        """Первая точка снаружи была `ago` назад (интервал ≥ 60 с без ожидания в тесте)."""
        await sql(
            self.url,
            "update care_recipients set outside_candidate_since = :t, outside_candidate_count = 1 "
            "where id = :r",
            t=datetime.now(UTC) - ago,
            r=self.rid,
        )


async def make_env(clean_db: str, **settings: object) -> AsyncIterator[Env]:
    limiter.reset()
    app = create_app(make_settings(DATABASE_URL=clean_db, **settings))
    app.state.token_verifier = verifier()
    app.state.storage = FakeStorage()
    telegram = FakeTelegram()
    app.state.telegram = telegram
    async with app.router.lifespan_context(app), client_for(app) as c:
        rid, device = await device_for(c, OWNER)
        await add_member(clean_db, rid, MEMBER)
        for user, locale in ((OWNER, "ru"), (MEMBER, "ky")):
            await sql(
                clean_db,
                "insert into profiles (id, full_name, locale) values (:u, 'Семья', :l)",
                u=user,
                l=locale,
            )
            await sql(
                clean_db,
                "insert into telegram_links (user_id, chat_id) values (:u, :c)",
                u=user,
                c=CHATS[user],
            )
        yield Env(c, clean_db, rid, device, telegram)


@pytest.fixture
async def env(clean_db: str) -> AsyncIterator[Env]:
    async for e in make_env(clean_db, DEMO_MODE=True):
        yield e


async def enable_zone(e: Env, radius: int = 500, enabled: bool = True) -> None:
    resp = await e.c.patch(
        f"/api/recipients/{e.rid}",
        headers=auth_header(OWNER),
        json={
            "home_lat": HOME[0],
            "home_lng": HOME[1],
            "safe_zone_radius_m": radius,
            "safe_zone_enabled": enabled,
        },
    )
    assert resp.status_code == 200, resp.text


async def set_local_time(e: Env, night: bool) -> None:
    """Пояс, где сейчас ночь (22–06) или день — без подмены системного времени."""
    now = datetime.now(UTC)
    for offset in range(-12, 15):
        hour = (now + timedelta(hours=offset)).time()
        is_night = hour >= NIGHT_START or hour < NIGHT_END
        # Подальше от границ, чтобы тест не зависел от секунд.
        if is_night == night and hour.hour not in (5, 21, 22, 6):
            tz = f"Etc/GMT{-offset:+d}" if offset else "UTC"
            await sql(e.url, "update care_recipients set timezone = :tz where id = :r", tz=tz, r=e.rid)
            return
    raise AssertionError("no timezone found")


async def test_heartbeat_without_point_keeps_state(env: Env) -> None:
    assert await env.beat() == {"geofence_state": "unknown"}
    assert (await sql(env.url, "select count(*) from location_pings"))[0][0] == 0


async def test_point_inside_sets_inside_without_alert_and_is_in_track(env: Env) -> None:
    await enable_zone(env)
    assert await env.beat(at(100)) == {"geofence_state": "inside"}
    assert await env.alerts() == [] and env.telegram.sent == []
    loc = await env.c.get(f"/api/recipients/{env.rid}/location", headers=auth_header(MEMBER))
    assert loc.status_code == 200, loc.text
    body = loc.json()
    assert body["geofence_state"] == "inside" and body["safe_zone_enabled"] is True
    assert body["last"]["lat"] == pytest.approx(at(100)["lat"]) and body["last"]["accuracy_m"] == 20
    assert len(body["points"]) == 1 and body["home_lat"] == HOME[0] and body["safe_zone_radius_m"] == 500


async def test_exit_needs_confirmation_then_one_alert_and_return(env: Env) -> None:
    await set_local_time(env, night=False)
    await enable_zone(env)
    await env.beat(at(100))
    # Первая точка снаружи — только кандидат.
    assert await env.beat(at(800)) == {"geofence_state": "inside"}
    state = await env.state()
    assert state[0] == "inside" and state[1] is not None and state[2] == 1
    assert await env.alerts() == []
    # Вторая точка через ≥ 60 с — выход, одна тревога и Telegram с точкой всем в круге.
    await env.start_exit()
    assert await env.beat(at(800)) == {"geofence_state": "outside"}
    alerts = await env.alerts()
    assert [(k, s) for k, s, _ in alerts] == [("geofence_exit", "warning")]
    assert alerts[0][2]["distance_m"] == 800 and alerts[0][2]["night"] is False
    assert "выход за безопасную зону, ≈800 м от дома" in env.telegram.first(CHATS[OWNER])
    assert "коопсуз аймактан чыгуу, үйдөн ≈800 м" in env.telegram.first(CHATS[MEMBER])
    assert sorted(c for c, *_ in env.telegram.locations) == sorted(CHATS.values())
    sent = await sql(env.url, "select telegram_sent_at is not null from alerts")
    assert sent == [(True,)]

    # Ещё точки снаружи и в полосе гистерезиса — без новых тревог.
    await env.beat(at(1500))
    assert await env.beat(at(450)) == {"geofence_state": "outside"}
    assert len(await env.alerts()) == 1
    # Ближе 0.8R — возврат.
    assert await env.beat(at(300)) == {"geofence_state": "inside"}
    alerts = await env.alerts()
    assert [(k, s) for k, s, _ in alerts] == [("geofence_exit", "warning"), ("geofence_return", "info")]
    assert any("снова в безопасной зоне" in t for _, t in env.telegram.sent)


async def test_night_exit_is_critical(env: Env) -> None:
    await set_local_time(env, night=True)
    await enable_zone(env)
    await env.start_exit()
    await env.beat(at(900))
    assert [(k, s) for k, s, _ in await env.alerts()] == [("geofence_exit", "critical")]
    assert "выход за безопасную зону ночью, ≈900 м" in env.telegram.first(CHATS[OWNER])
    # Ночной выход — повод из быта: уровень сигналов растёт, о нём — отдельное сообщение.
    assert any(t.startswith("🔔") for _, t in env.telegram.sent)


async def test_inaccurate_point_updates_last_but_not_state(env: Env) -> None:
    await enable_zone(env)
    await env.beat(at(100))
    await env.start_exit()
    assert await env.beat(at(800, accuracy=400)) == {"geofence_state": "inside"}
    assert await env.beat(at(800, accuracy=None)) == {"geofence_state": "inside"}
    state = await env.state()
    assert state[0] == "inside" and state[2] == 1
    assert state[3] == pytest.approx(at(800)["lat"]) and state[5] is None
    assert await env.alerts() == []
    assert (await sql(env.url, "select count(*) from location_pings"))[0][0] == 3


async def test_disabled_zone_only_records_points(env: Env) -> None:
    await enable_zone(env, enabled=False)
    await env.start_exit()
    assert await env.beat(at(5000)) == {"geofence_state": "unknown"}
    assert await env.alerts() == []
    assert (await sql(env.url, "select count(*) from location_pings"))[0][0] == 1


async def test_changing_zone_resets_state(env: Env) -> None:
    await enable_zone(env)
    await env.start_exit()
    await env.beat(at(800))
    assert (await env.state())[0] == "outside"
    # Другой радиус: прежнее «снаружи» не значит ничего — без ложного возврата.
    await enable_zone(env, radius=1000)
    state = await env.state()
    assert state[0] == "unknown" and state[1] is None and state[2] == 0
    assert await env.beat(at(800)) == {"geofence_state": "inside"}
    assert [k for k, *_ in await env.alerts()] == ["geofence_exit"]
    # Изменение без зоны (имя) состояние не трогает.
    await env.c.patch(f"/api/recipients/{env.rid}", headers=auth_header(OWNER), json={"display_name": "Апа"})
    assert (await env.state())[0] == "inside"


@pytest.mark.parametrize(
    "body",
    [
        {"lat": 42.0},
        {"lng": 74.0},
        {"lat": 91, "lng": 0},
        {"lat": 0, "lng": 181},
        {"lat": 0, "lng": 0, "accuracy": -1},
    ],
)
async def test_heartbeat_validation(env: Env, body: dict) -> None:
    resp = await env.c.post("/api/device/heartbeat", headers=env.device, json=body)
    assert resp.status_code == 422


async def sos(e: Env, **body: object) -> httpx.Response:
    return await e.c.post("/api/device/sos", headers=e.device, json={"kind": "sos", **body})


async def test_sos_with_point_alerts_critical_and_sends_location(env: Env) -> None:
    client_ts = datetime.now(UTC).replace(microsecond=0)
    resp = await sos(env, **at(300, accuracy=12), client_ts=client_ts.isoformat())
    assert resp.status_code == 201, resp.text
    alert_id = resp.json()["alert_id"]
    [(kind, severity, payload)] = await env.alerts()
    assert (kind, severity) == ("sos", "critical")
    assert payload["lat"] == pytest.approx(at(300)["lat"]) and payload["accuracy"] == 12
    assert payload["client_ts"] == client_ts.isoformat()
    text = env.telegram.first(CHATS[OWNER])
    assert text.startswith("🆘") and "«Мне плохо»" in text and "(точность ≈12 м)" in text
    assert f"{at(300)['lat']:.5f}, {HOME[1]:.5f}" in text and "задержкой" not in text
    assert "тактыгы ≈12 м" in env.telegram.first(CHATS[MEMBER])
    assert len(env.telegram.locations) == 2
    # Точка SOS попадает в трек и в последнюю точку, геозона не трогается.
    state = await env.state()
    assert state[0] == "unknown" and state[3] == pytest.approx(at(300)["lat"])

    # Повтор из outbox с тем же client_ts — та же тревога, без второго сообщения.
    again = await sos(env, **at(300, accuracy=12), client_ts=client_ts.isoformat())
    assert again.status_code == 201 and again.json()["alert_id"] == alert_id
    assert len(await env.alerts()) == 1 and len(env.telegram.sent) == 2


async def test_sos_without_point_and_delayed(env: Env) -> None:
    old = datetime.now(UTC) - timedelta(minutes=12)
    resp = await env.c.post(
        "/api/device/sos", headers=env.device, json={"kind": "lost", "client_ts": old.isoformat()}
    )
    assert resp.status_code == 201, resp.text
    [(kind, severity, payload)] = [a for a in await env.alerts() if a[0] == "lost"]
    assert (kind, severity) == ("lost", "critical") and payload["lat"] is None
    text = env.telegram.first(CHATS[OWNER])
    assert "координаты не переданы" in text and "(отправлено с задержкой: нет интернета)" in text
    assert "координаттар берилген жок" in env.telegram.first(CHATS[MEMBER])
    assert env.telegram.locations == []
    assert (await sql(env.url, "select count(*) from location_pings"))[0][0] == 0


@pytest.mark.parametrize(
    "body",
    [
        {"kind": "help"},
        {"kind": "sos", "lat": 42.0},
        {"kind": "sos", "lat": 0, "lng": 0, "accuracy": 100_001},
        {"kind": "sos", "client_ts": "2026-12-02T10:00:00"},
        {"kind": "sos", "extra": 1},
    ],
)
async def test_sos_validation(env: Env, body: dict) -> None:
    resp = await env.c.post("/api/device/sos", headers=env.device, json=body)
    assert resp.status_code == 422, resp.text


async def test_sos_needs_device(env: Env) -> None:
    resp = await env.c.post("/api/device/sos", headers={"X-Device-Token": "nope"}, json={"kind": "sos"})
    assert resp.status_code == 401


async def test_location_is_for_circle_only_and_hours_bounds(env: Env) -> None:
    other_rid, other_device = await device_for(env.c, STRANGER)
    await env.c.post("/api/device/heartbeat", headers=other_device, json=at(100))
    await env.beat(at(50))
    loc = await env.c.get(f"/api/recipients/{env.rid}/location", headers=auth_header(OWNER))
    assert len(loc.json()["points"]) == 1
    stranger = await env.c.get(f"/api/recipients/{env.rid}/location", headers=auth_header(STRANGER))
    assert stranger.status_code == 404
    for hours in (0, 169):
        resp = await env.c.get(
            f"/api/recipients/{env.rid}/location", params={"hours": hours}, headers=auth_header(OWNER)
        )
        assert resp.status_code == 422
    # Точки старше периода не попадают в трек, последняя точка остаётся.
    await sql(env.url, "update location_pings set created_at = now() - interval '3 hours'")
    loc = await env.c.get(
        f"/api/recipients/{env.rid}/location", params={"hours": 2}, headers=auth_header(OWNER)
    )
    assert loc.json()["points"] == [] and loc.json()["last"] is not None
    empty = await env.c.get(f"/api/recipients/{other_rid}/location", headers=auth_header(STRANGER))
    assert empty.json()["last"] is not None


async def test_fake_location_gives_one_exit_alert(env: Env) -> None:
    await set_local_time(env, night=False)
    await enable_zone(env)
    await env.beat(at(100))
    resp = await env.c.post("/api/dev/fake-location", headers=env.device, json=at(1200))
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"geofence_state": "outside"}
    assert [(k, s) for k, s, _ in await env.alerts()] == [("geofence_exit", "warning")]
    # Повтор снаружи — без новой тревоги; возврат по JWT участника круга.
    await env.c.post("/api/dev/fake-location", headers=env.device, json=at(1300))
    back = await env.c.post(
        "/api/dev/fake-location", headers=auth_header(MEMBER), json={**at(0), "recipient_id": env.rid}
    )
    assert back.json() == {"geofence_state": "inside"}
    assert [k for k, *_ in await env.alerts()] == ["geofence_exit", "geofence_return"]
    stranger = await env.c.post(
        "/api/dev/fake-location", headers=auth_header(STRANGER), json={**at(0), "recipient_id": env.rid}
    )
    assert stranger.status_code == 404
    no_rid = await env.c.post("/api/dev/fake-location", headers=auth_header(MEMBER), json=at(0))
    assert no_rid.status_code == 422


async def test_fake_location_is_404_without_demo_mode(clean_db: str) -> None:
    async for e in make_env(clean_db):
        resp = await e.c.post("/api/dev/fake-location", headers=e.device, json=at(1200))
        assert resp.status_code == 404


async def fall(e: Env, **body: object) -> httpx.Response:
    return await e.c.post("/api/device/fall", headers=e.device, json={"peak_g": 3.4, **body})


async def test_fall_no_response_and_needs_help_are_critical_with_point(env: Env) -> None:
    resp = await fall(env, response="no_response", **at(200, accuracy=30))
    assert resp.status_code == 201, resp.text
    first = env.telegram.first(CHATS[OWNER])
    assert first.startswith("🚨") and "не было ответа 30 секунд" in first and "(точность ≈30 м)" in first
    assert len(env.telegram.locations) == 2
    client_ts = datetime.now(UTC).replace(microsecond=0).isoformat()
    help_resp = await fall(env, response="needs_help", client_ts=client_ts)
    assert help_resp.status_code == 201
    falls = [(s, p["response"], p["peak_g"], p["lat"]) for k, s, p in await env.alerts() if k == "fall"]
    assert sorted(falls, key=lambda f: f[1]) == [
        ("critical", "needs_help", 3.4, None),
        ("critical", "no_response", 3.4, pytest.approx(at(200)["lat"])),
    ]
    assert any("«Нужна помощь»" in t and "координаты не переданы" in t for _, t in env.telegram.sent)
    # Два падения за 60 дней — сигнал быта: уровень растёт, о нём — отдельное сообщение.
    assert any(t.startswith("🔔") for _, t in env.telegram.sent)
    # Повтор из outbox — без второй тревоги.
    again = await fall(env, response="needs_help", client_ts=client_ts)
    assert again.json()["alert_id"] == help_resp.json()["alert_id"]
    assert len([a for a in await env.alerts() if a[0] == "fall"]) == 2


async def test_fall_confirmed_ok_is_info_without_point(env: Env) -> None:
    resp = await fall(env, response="confirmed_ok", peak_g=2.8, **at(200))
    assert resp.status_code == 201, resp.text
    [(kind, severity, payload)] = await env.alerts()
    assert (kind, severity, payload["response"], payload["lat"]) == ("fall", "info", "confirmed_ok", None)
    assert env.telegram.first(CHATS[OWNER]).startswith("ℹ️") and env.telegram.locations == []
    assert "«Я в порядке»" in env.telegram.first(CHATS[OWNER])
    assert len(env.telegram.sent) == 2  # по одному в каждый чат, без сообщения об уровне


@pytest.mark.parametrize(
    "body",
    [
        {"response": "maybe"},
        {"response": "needs_help", "peak_g": -1},
        {"response": "needs_help", "peak_g": 51},
        {"response": "needs_help", "lat": 1},
        {"response": "needs_help", "client_ts": "2026-12-02T10:00:00"},
    ],
)
async def test_fall_validation(env: Env, body: dict) -> None:
    resp = await env.c.post("/api/device/fall", headers=env.device, json={"peak_g": 3, **body})
    assert resp.status_code == 422, resp.text


async def test_fall_sensor_status_reaches_family(env: Env) -> None:
    devices = await env.c.get(f"/api/recipients/{env.rid}/devices", headers=auth_header(OWNER))
    assert [d["fall_sensor"] for d in devices.json()] == [None]
    await env.beat({"fall_sensor": "unavailable"})
    await env.beat()  # отметка без поля не стирает известное значение
    devices = await env.c.get(f"/api/recipients/{env.rid}/devices", headers=auth_header(OWNER))
    assert [d["fall_sensor"] for d in devices.json()] == ["unavailable"]
    bad = await env.c.post("/api/device/heartbeat", headers=env.device, json={"fall_sensor": "broken"})
    assert bad.status_code == 422
