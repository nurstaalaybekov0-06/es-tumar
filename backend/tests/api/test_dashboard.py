"""Задача 3.9: данные кабинета — обзор, индекс, тесты часов, игры, тревоги, просьба о проверке (ТЗ 6.1)."""

from __future__ import annotations

import json
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import httpx
import pytest

from app.api.public import get_recognizer
from app.main import create_app
from app.ratelimit import limiter
from app.services.clock.recognizer import LabelHintRecognizer
from tests.api.conftest import client_for
from tests.api.test_recipients import FakeStorage, add_member, sql
from tests.api.test_sessions import attempt, device_for, drawing_for
from tests.auth import auth_header, verifier
from tests.conftest import make_settings

OWNER = uuid.uuid4()
MEMBER = uuid.uuid4()
STRANGER = uuid.uuid4()
TZ = ZoneInfo("Asia/Bishkek")


@pytest.fixture
async def env(clean_db: str) -> AsyncIterator[tuple[httpx.AsyncClient, str, str, dict]]:
    limiter.reset()
    app = create_app(make_settings(DATABASE_URL=clean_db))
    app.state.token_verifier = verifier()
    app.state.storage = FakeStorage()
    app.dependency_overrides[get_recognizer] = LabelHintRecognizer
    async with app.router.lifespan_context(app), client_for(app) as c:
        rid, device = await device_for(c, OWNER)
        await add_member(clean_db, rid, MEMBER)
        yield c, clean_db, rid, device


def today() -> datetime:
    return datetime.now(UTC)


async def get(c: httpx.AsyncClient, path: str, user: uuid.UUID = MEMBER) -> dict | list:
    resp = await c.get(f"/api{path}", headers=auth_header(user))
    assert resp.status_code == 200, resp.text
    return resp.json()


SNAPSHOT_SQL = (
    "insert into index_snapshots (recipient_id, day, value, domains, metrics_used, baseline_ready) "
    "values (:r, :d, :v, cast(:dom as jsonb), '{}', true)"
)


async def test_overview_for_new_recipient(env) -> None:
    c, _, rid, _ = env
    out = await get(c, f"/recipients/{rid}/overview")
    assert out["recipient"]["display_name"] == "Апа" and out["recipient"]["role"] == "member"
    assert out["recipient"]["active_devices"] == 1 and out["recipient"]["checked_in_today"] is False
    assert out["signals"]["level"] == "watch"
    index = out["index"]
    assert index["calculated"] is True and index["baseline_ready"] is False
    assert index["sessions_to_baseline"] == 7 and index["value"] is None and index["points"] == []
    assert out["next_check_in_days"] == 0 and out["last_clock_test"] is None
    assert (
        out["observations"]["last_iqcode"] is None and out["observations"]["next_questionnaire_in_days"] == 0
    )
    assert out["medication"] == {"today": [], "adherence_7d": None, "adherence_30d": None}
    assert out["unread_alerts"] == [] and out["recent_alerts"] == []


async def test_sessions_to_baseline_counts_warmup_and_observations(env) -> None:
    c, url, rid, _ = env
    insert = (
        "insert into game_results (recipient_id, game, counts_for_index, metrics, started_at, finished_at, "
        "local_day) values (:r, 'sequence', true, '{}', :t, :t, :d)"
    )
    start = today() - timedelta(days=10)
    await sql(url, insert, r=rid, t=start, d=start.astimezone(TZ).date())
    assert (await get(c, f"/recipients/{rid}/index"))["sessions_to_baseline"] == 6
    for i in (2, 3, 4):  # дни после привыкания
        moment = start + timedelta(days=i)
        await sql(url, insert, r=rid, t=moment, d=moment.astimezone(TZ).date())
    assert (await get(c, f"/recipients/{rid}/index"))["sessions_to_baseline"] == 2


async def test_index_series_trend_labels_and_checks(env) -> None:
    c, url, rid, device = env
    local = today().astimezone(TZ).date()
    domains = json.dumps(
        {"memory": {"z": -0.7, "label": "slightly_below"}, "speed": {"z": 0.1, "label": "normal"}}
    )
    started = await c.post("/api/device/sessions", headers=device, json={"kind": "screening", "context": {}})
    sid = started.json()["session_id"]
    clock = await c.post("/api/device/clock-tests", headers=device, json=drawing_for(sid))
    assert clock.status_code == 201, clock.text
    clock_id = (await sql(url, "select id from clock_tests"))[0][0]
    # Снимки — после теста: сохранение результата пересчитывает сегодняшний снимок.
    await sql(url, "delete from index_snapshots")
    for days_ago, value in ((100, 99), (40, 101), (28, 100), (1, 92), (0, 84)):
        await sql(url, SNAPSHOT_SQL, r=rid, d=local - timedelta(days=days_ago), v=value, dom=domains)

    index = await get(c, f"/recipients/{rid}/index?days=90")
    assert index["points"][0]["day"] == (local - timedelta(days=40)).isoformat()  # 100 дней назад — вне окна
    assert index["value"] == 84 and index["label"] == "orange" and index["trend"] == -16.0
    assert index["domains"] == [
        {"key": "memory", "z": -0.7, "label": "slightly_below"},
        {"key": "speed", "z": 0.1, "label": "normal"},
    ]
    assert [p["label"] for p in index["points"]] == ["green", "green", "yellow", "orange"]
    assert len(index["checks"]) == 1 and index["checks"][0]["clock_test_id"] == str(clock_id)
    short = await get(c, f"/recipients/{rid}/index?days=7")
    assert len(short["points"]) == 2
    for bad in ("days=0", "days=366"):
        assert (
            await c.get(f"/api/recipients/{rid}/index?{bad}", headers=auth_header(OWNER))
        ).status_code == 422


async def test_supervised_index_not_calculated(env) -> None:
    c, _, rid, _ = env
    await c.patch(f"/api/recipients/{rid}", headers=auth_header(OWNER), json={"support_level": "supervised"})
    assert (await get(c, f"/recipients/{rid}/overview"))["index"]["calculated"] is False


async def test_clock_tests_list_without_raw_and_detail_with_raw(env) -> None:
    c, url, rid, device = env
    sid = (
        await c.post("/api/device/sessions", headers=device, json={"kind": "screening", "context": {}})
    ).json()["session_id"]
    assert (await c.post("/api/device/clock-tests", headers=device, json=drawing_for(sid))).status_code == 201
    test_id = str((await sql(url, "select id from clock_tests"))[0][0])
    items = await get(c, f"/recipients/{rid}/clock-tests")
    assert [i["id"] for i in items] == [test_id] and "raw" not in items[0]
    assert items[0]["context"] == {"assisted": False, "excluded_from_index": False, "excluded_reason": None}

    ru = await get(c, f"/clock-tests/{test_id}?lang=ru")
    ky = await get(c, f"/clock-tests/{test_id}?lang=ky")
    assert ru["raw"]["strokes"] and ru["total"] == items[0]["total"]
    assert any(f["code"] == "NUMBERS_MISSING" for f in ru["findings"])
    missing_ru = next(f["text"] for f in ru["findings"] if f["code"] == "NUMBERS_MISSING")
    missing_ky = next(f["text"] for f in ky["findings"] if f["code"] == "NUMBERS_MISSING")
    assert missing_ru == "Не хватает цифр 4 и 9" and missing_ky != missing_ru
    assert ru["level_text"] != ky["level_text"]
    stranger = auth_header(STRANGER)
    assert (await c.get(f"/api/clock-tests/{test_id}", headers=stranger)).status_code == 404
    assert (await c.get(f"/api/recipients/{rid}/clock-tests", headers=stranger)).status_code == 404
    assert (await c.get(f"/api/clock-tests/{uuid.uuid4()}", headers=auth_header(OWNER))).status_code == 404


async def test_games_filter_and_context(env) -> None:
    c, url, rid, device = env
    sid = (
        await c.post(
            "/api/device/sessions", headers=device, json={"kind": "daily", "context": {"feeling": "bad"}}
        )
    ).json()["session_id"]
    for game in ("sequence", "pairs"):
        resp = await c.post("/api/device/games", headers=device, json=attempt(game, session_id=sid))
        assert resp.status_code == 201, resp.text
    old = today() - timedelta(days=100)
    await sql(
        url,
        "insert into game_results (recipient_id, game, counts_for_index, metrics, started_at, finished_at, "
        "local_day) values (:r, 'sequence', true, '{}', :t, :t, :d)",
        r=rid,
        t=old,
        d=old.date(),
    )
    games = await get(c, f"/recipients/{rid}/games")
    assert sorted(g["game"] for g in games) == ["pairs", "sequence"]
    assert games[0]["context"] == {
        "assisted": False,
        "excluded_from_index": True,
        "excluded_reason": "unwell",
    }
    only = await get(c, f"/recipients/{rid}/games?game=pairs&days=365")
    assert [g["game"] for g in only] == ["pairs"]
    assert len(await get(c, f"/recipients/{rid}/games?days=365&game=sequence")) == 2
    assert (
        await c.get(f"/api/recipients/{rid}/games?game=chess", headers=auth_header(OWNER))
    ).status_code == 422


ALERT_SQL = (
    "insert into alerts (recipient_id, kind, severity, payload, created_at) "
    "values (:r, :k, :s, cast(:p as jsonb), :t) returning id"
)


async def test_alerts_feed_pagination_filter_ack(env) -> None:
    c, url, rid, _ = env
    same = today() - timedelta(hours=2)
    ids = []
    for kind, severity, payload, moment in (
        ("decline", "warning", {"rule": "R1"}, same),
        ("clock_drop", "warning", {"rule": "R3", "total": 6}, same),
        ("geofence_return", "info", {}, same),
        ("decline", "warning", {"rule": "R5", "topic": "orientation"}, today() - timedelta(days=3)),
    ):
        ids.append(
            (await sql(url, ALERT_SQL, r=rid, k=kind, s=severity, p=json.dumps(payload), t=moment))[0][0]
        )

    seen, cursor = [], None
    while True:
        params = {"limit": 2, **({"before": cursor} if cursor else {})}
        resp = await c.get(f"/api/recipients/{rid}/alerts", params=params, headers=auth_header(MEMBER))
        page = resp.json()
        seen += [a["id"] for a in page["items"]]
        cursor = page["next_before"]
        if not cursor:
            break
    assert len(seen) == len(set(seen)) == 4

    declines = await get(c, f"/recipients/{rid}/alerts?kind=decline")
    texts = [a["text"] for a in declines["items"]]
    assert texts[0].startswith("Апа: показатели памяти") and texts[1].startswith("Апа: в последней проверке")
    clock = (await get(c, f"/recipients/{rid}/alerts?kind=clock_drop"))["items"][0]
    assert "(6/10)" in clock["text"]

    overview = await get(c, f"/recipients/{rid}/overview")
    assert len(overview["unread_alerts"]) == 3 and len(overview["recent_alerts"]) == 4

    first = await c.post(f"/api/alerts/{ids[0]}/ack", headers=auth_header(MEMBER))
    assert first.status_code == 200 and first.json()["acknowledged_by"] == str(MEMBER)
    again = await c.post(f"/api/alerts/{ids[0]}/ack", headers=auth_header(OWNER))
    assert again.json()["acknowledged_by"] == str(MEMBER)  # первое подтверждение не перезаписывается
    assert (await c.post(f"/api/alerts/{ids[1]}/ack", headers=auth_header(STRANGER))).status_code == 404
    assert (await c.post(f"/api/alerts/{uuid.uuid4()}/ack", headers=auth_header(OWNER))).status_code == 404
    assert len((await get(c, f"/recipients/{rid}/overview"))["unread_alerts"]) == 2
    for query in ("limit=0", "limit=101", "kind=nope", "before=yesterday"):
        assert (
            await c.get(f"/api/recipients/{rid}/alerts?{query}", headers=auth_header(OWNER))
        ).status_code == 422


async def test_request_test(env) -> None:
    c, _, rid, device = env
    sid = (
        await c.post("/api/device/sessions", headers=device, json={"kind": "screening", "context": {}})
    ).json()["session_id"]
    await c.post(f"/api/device/sessions/{sid}/finish", headers=device, json={"steps": {}})
    assert (await get(c, f"/recipients/{rid}/overview"))["next_check_in_days"] == 28
    resp = await c.post(f"/api/recipients/{rid}/request-test", headers=auth_header(MEMBER))
    assert resp.status_code == 200 and resp.json()["test_requested_at"]
    overview = await get(c, f"/recipients/{rid}/overview")
    assert overview["next_check_in_days"] == 0 and overview["test_requested_at"] is not None
    assert (
        await c.post(f"/api/recipients/{rid}/request-test", headers=auth_header(STRANGER))
    ).status_code == 404
    await c.patch(f"/api/recipients/{rid}", headers=auth_header(OWNER), json={"support_level": "supervised"})
    blocked = await c.post(f"/api/recipients/{rid}/request-test", headers=auth_header(OWNER))
    assert blocked.status_code == 409 and blocked.json()["code"] == "SESSIONS_DISABLED"


async def test_medication_today_and_adherence(env) -> None:
    c, url, rid, _ = env
    reminder = (
        await sql(
            url,
            "insert into reminders (recipient_id, kind, title, times, created_by) "
            "values (:r, 'medication', 'Эналаприл', array['08:00'], :u) returning id",
            r=rid,
            u=OWNER,
        )
    )[0][0]
    event = (
        "insert into reminder_events (reminder_id, recipient_id, scheduled_for, status) "
        "values (:m, :r, :t, :s)"
    )
    now = today()
    local_midnight = datetime.combine(now.astimezone(TZ).date(), datetime.min.time(), TZ)
    await sql(url, event, m=reminder, r=rid, t=local_midnight + timedelta(minutes=1), s="confirmed")
    for days_ago, status in ((2, "confirmed"), (3, "missed"), (10, "missed"), (12, "missed")):
        await sql(url, event, m=reminder, r=rid, t=now - timedelta(days=days_ago), s=status)
    medication = (await get(c, f"/recipients/{rid}/overview"))["medication"]
    assert [e["title"] for e in medication["today"]] == ["Эналаприл"]
    assert medication["adherence_7d"] == 67 and medication["adherence_30d"] == 40


async def test_overview_private_to_circle(env) -> None:
    c, _, rid, _ = env
    for path in ("overview", "index", "games", "alerts"):
        resp = await c.get(f"/api/recipients/{rid}/{path}", headers=auth_header(STRANGER))
        assert resp.status_code == 404, path
