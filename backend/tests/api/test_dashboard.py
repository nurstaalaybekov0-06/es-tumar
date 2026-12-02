"""Задача 3.9: данные кабинета — обзор, индекс, тесты часов, игры, тревоги, просьба о проверке (ТЗ 6.1)."""

from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

import httpx
import pytest
from sqlalchemy import event

from app.api.public import get_recognizer
from app.main import create_app
from app.ratelimit import limiter
from app.services.clock.recognizer import LabelHintRecognizer
from app.services.dashboard import remaining_daily_sessions
from tests.api.conftest import client_for
from tests.api.test_recipients import FakeStorage, add_member, sql
from tests.api.test_sessions import SCREENING_STEPS, attempt, device_for, drawing_for, save_screening_games
from tests.auth import auth_header, verifier
from tests.conftest import make_settings

OWNER = uuid.uuid4()
MEMBER = uuid.uuid4()
STRANGER = uuid.uuid4()
TZ = ZoneInfo("Asia/Bishkek")
SEQUENCE_METRICS = '{"span": 4, "mean_inter_tap_ms": 550}'


@pytest.fixture
def overview_statements() -> list[str]:
    return []


@pytest.fixture
async def env(
    clean_db: str, overview_statements: list[str]
) -> AsyncIterator[tuple[httpx.AsyncClient, str, str, dict]]:
    limiter.reset()
    app = create_app(make_settings(DATABASE_URL=clean_db))
    app.state.token_verifier = verifier()
    app.state.storage = FakeStorage()
    app.dependency_overrides[get_recognizer] = LabelHintRecognizer
    async with app.router.lifespan_context(app), client_for(app) as c:
        rid, device = await device_for(c, OWNER)
        await add_member(clean_db, rid, MEMBER)

        def track_statement(_conn, _cursor, statement: str, _parameters, _context, _many) -> None:
            overview_statements.append(statement)

        event.listen(app.state.engine.sync_engine, "before_cursor_execute", track_statement)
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


async def test_overview_for_new_recipient(env, overview_statements: list[str]) -> None:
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
    assert len(overview_statements) <= 16


def test_daily_progress_uses_usable_observations_per_metric() -> None:
    start = datetime(2026, 1, 1).date()
    sequence = json.loads(SEQUENCE_METRICS)
    assert remaining_daily_sessions([], start) == 7
    assert remaining_daily_sessions([("sequence", start, sequence)], start) == 6
    assert remaining_daily_sessions([("sequence", start, sequence)], start + timedelta(days=2)) == 5
    rows = [
        ("sequence", start + timedelta(days=day), sequence if day % 2 == 0 else {"span": 4})
        for day in range(7)
    ]
    rows += [("trail", start + timedelta(days=day), {"duration_ms": 4000}) for day in range(2, 7)]
    # span готова, у seq_rt 3 наблюдения, у trail только 3 после привыкания.
    assert remaining_daily_sessions(rows, start + timedelta(days=6)) == 2
    rows += [("trail", start + timedelta(days=day), {"duration_ms": 4000}) for day in (7, 8)]
    assert remaining_daily_sessions(rows, start + timedelta(days=8)) == 0


def test_daily_progress_respects_extended_window() -> None:
    start = datetime(2026, 1, 1).date()
    sequence = json.loads(SEQUENCE_METRICS)
    pairs = {"efficiency": 0.5, "duration_ms": 4000}
    rows = [
        (game, start + timedelta(days=day), metrics)
        for game, metrics in (("sequence", sequence), ("pairs", pairs))
        for day in (0, 25, 35, 45, 55)
    ]
    assert remaining_daily_sessions(rows, start + timedelta(days=59)) == 1
    assert remaining_daily_sessions(rows, start + timedelta(days=60)) is None


async def test_sessions_to_baseline_counts_warmup_and_observations(env) -> None:
    c, url, rid, _ = env
    insert = (
        "insert into game_results (recipient_id, game, counts_for_index, metrics, started_at, finished_at, "
        "local_day) values (:r, :game, :counts, cast(:metrics as jsonb), :t, :t, :d)"
    )
    start = datetime.combine(today().astimezone(TZ).date(), time.min, TZ)
    await sql(
        url, insert, r=rid, game="sequence", counts=True, metrics=SEQUENCE_METRICS, t=start, d=start.date()
    )
    assert (await get(c, f"/recipients/{rid}/index"))["sessions_to_baseline"] == 6

    await sql(url, "delete from game_results where recipient_id = :r", r=rid)
    start -= timedelta(days=10)
    await sql(
        url, insert, r=rid, game="sequence", counts=True, metrics=SEQUENCE_METRICS, t=start, d=start.date()
    )
    for i in (2, 3, 4):  # дни после привыкания
        moment = start + timedelta(days=i)
        await sql(
            url,
            insert,
            r=rid,
            game="sequence",
            counts=True,
            metrics=SEQUENCE_METRICS,
            t=moment,
            d=moment.date(),
        )
    for i in (5, 6, 7):  # ежемесячные результаты и повтор daily не приближают норму
        moment = start + timedelta(days=i)
        await sql(
            url, insert, r=rid, game="recall", counts=True, metrics='{"hits": 3}', t=moment, d=moment.date()
        )
        await sql(
            url,
            insert,
            r=rid,
            game="sequence",
            counts=False,
            metrics=SEQUENCE_METRICS,
            t=moment,
            d=moment.date(),
        )
    assert (await get(c, f"/recipients/{rid}/index"))["sessions_to_baseline"] == 2
    await sql(
        url,
        "update care_recipients set baseline_reset_at = :t where id = :r",
        r=rid,
        t=start + timedelta(days=5),
    )
    assert (await get(c, f"/recipients/{rid}/index"))["sessions_to_baseline"] == 7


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
    assert len(short["points"]) == 2 and short["trend"] == -16.0
    await sql(url, "delete from index_snapshots where day = :d", d=local - timedelta(days=28))
    assert (await get(c, f"/recipients/{rid}/index"))["trend"] is None
    for bad in ("days=0", "days=366"):
        assert (
            await c.get(f"/api/recipients/{rid}/index?{bad}", headers=auth_header(OWNER))
        ).status_code == 422


async def test_supervised_index_not_calculated(env) -> None:
    c, url, rid, device = env
    local = today().astimezone(TZ).date()
    await sql(url, SNAPSHOT_SQL, r=rid, d=local - timedelta(days=1), v=87, dom="{}")
    await c.patch(f"/api/recipients/{rid}", headers=auth_header(OWNER), json={"support_level": "supervised"})
    overview = await get(c, f"/recipients/{rid}/overview")
    assert overview["next_check_in_days"] is None
    index = overview["index"]
    assert index["calculated"] is False and index["baseline_ready"] is False
    assert index["value"] is None and index["sessions_to_baseline"] is None and index["domains"] == []
    assert index["points"][0]["value"] == 87
    assert (await c.get("/api/device/me", headers=device)).json()["test_due"] is False


async def test_index_reset_preserves_history_without_reusing_old_norm(env) -> None:
    c, url, rid, _ = env
    now = today()
    local = now.astimezone(TZ).date()
    for offset, value in ((1, 88), (28, 100)):
        await sql(url, SNAPSHOT_SQL, r=rid, d=local - timedelta(days=offset), v=value, dom="{}")
    await sql(url, "update care_recipients set baseline_reset_at = :t where id = :r", r=rid, t=now)
    index = await get(c, f"/recipients/{rid}/index")
    assert [p["value"] for p in index["points"]] == [100, 88]
    assert index["value"] is None and index["baseline_ready"] is False and index["sessions_to_baseline"] == 7
    await sql(url, SNAPSHOT_SQL, r=rid, d=local, v=91, dom="{}")
    assert (await get(c, f"/recipients/{rid}/index"))["trend"] is None


async def test_clock_tests_list_without_raw_and_detail_with_raw(env) -> None:
    c, url, rid, device = env
    sid = (
        await c.post("/api/device/sessions", headers=device, json={"kind": "screening", "context": {}})
    ).json()["session_id"]
    assert (await c.post("/api/device/clock-tests", headers=device, json=drawing_for(sid))).status_code == 201
    test_id = str((await sql(url, "select id from clock_tests"))[0][0])
    items = await get(c, f"/recipients/{rid}/clock-tests")
    assert [i["id"] for i in items] == [test_id] and "raw" not in items[0]
    assert items[0]["thumbnail"].startswith("data:image/png;base64,")
    assert items[0]["context"] == {"assisted": False, "excluded_from_index": False, "excluded_reason": None}
    last_clock = (await get(c, f"/recipients/{rid}/overview"))["last_clock_test"]
    assert last_clock["thumbnail"] == items[0]["thumbnail"] and "raw" not in last_clock
    await sql(url, "update clock_tests set thumbnail = null where id = :id", id=test_id)
    assert (await get(c, f"/recipients/{rid}/clock-tests"))[0]["thumbnail"] == items[0]["thumbnail"]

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


async def test_clock_education_text_on_detail_and_level_on_lists(env) -> None:
    c, url, rid, device = env
    await sql(url, "update care_recipients set education_years = null where id = :r", r=rid)
    assert (
        await c.post("/api/device/clock-tests", headers=device, json=drawing_for(None))
    ).status_code == 201
    test_id = (await get(c, f"/recipients/{rid}/clock-tests"))[0]["id"]
    ru = await get(c, f"/clock-tests/{test_id}?lang=ru")
    ky = await get(c, f"/clock-tests/{test_id}?lang=ky")
    assert ru["level"] is not None and ru["level"] == ky["level"]
    assert ru["education_note"] == "Результат зависит от образования"
    assert ky["education_note"] and ky["education_note"] != ru["education_note"]

    await sql(url, "update care_recipients set education_years = 4 where id = :r", r=rid)
    low_ru = await get(c, f"/clock-tests/{test_id}?lang=ru")
    low_ky = await get(c, f"/clock-tests/{test_id}?lang=ky")
    assert low_ru["level"] is None and low_ru["education_note"] is None
    assert low_ru["total"] == ru["total"] and low_ru["findings"] == ru["findings"]
    assert low_ru["level_text"].startswith("При небольшом опыте учёбы")
    assert low_ky["level_text"] != low_ru["level_text"]
    assert (await get(c, f"/recipients/{rid}/clock-tests"))[0]["level"] is None
    assert (await get(c, f"/recipients/{rid}/overview"))["last_clock_test"]["level"] is None


async def test_games_filter_and_context(env) -> None:
    c, url, rid, device = env
    sid = (
        await c.post(
            "/api/device/sessions",
            headers=device,
            json={"kind": "daily", "context": {"feeling": "bad"}, "assisted": True},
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
        "assisted": True,
        "excluded_from_index": True,
        "excluded_reason": "unwell",
    }
    only = await get(c, f"/recipients/{rid}/games?game=pairs&days=365")
    assert [g["game"] for g in only] == ["pairs"]
    assert len(await get(c, f"/recipients/{rid}/games?days=365&game=sequence")) == 2
    assert (
        await c.get(f"/api/recipients/{rid}/games?game=chess", headers=auth_header(OWNER))
    ).status_code == 422


async def test_games_and_check_markers_use_local_calendar_days(env) -> None:
    c, url, rid, device = env
    now = today()
    midnight = datetime.combine(now.astimezone(TZ).date(), time.min, TZ)
    clock = await c.post("/api/device/clock-tests", headers=device, json=drawing_for(None))
    assert clock.status_code == 201, clock.text
    test_id = (await get(c, f"/recipients/{rid}/clock-tests"))[0]["id"]
    await sql(url, "update clock_tests set created_at = :t where id = :id", t=midnight, id=test_id)
    checks = (await get(c, f"/recipients/{rid}/index?days=1"))["checks"]
    assert [row["day"] for row in checks] == [midnight.date().isoformat()]
    await sql(
        url,
        "update clock_tests set created_at = :t where id = :id",
        t=midnight + timedelta(days=1),
        id=test_id,
    )
    assert (await get(c, f"/recipients/{rid}/index?days=1"))["checks"] == []

    for moment in (midnight - timedelta(seconds=1), midnight, midnight + timedelta(days=1)):
        await sql(
            url,
            "insert into game_results (recipient_id, game, counts_for_index, metrics, started_at, "
            "finished_at, local_day) values (:r, 'sequence', true, '{}', :t, :t, :d)",
            r=rid,
            t=moment,
            d=moment.date(),
        )
    games = await get(c, f"/recipients/{rid}/games?days=1")
    assert [row["local_day"] for row in games] == [midnight.date().isoformat()]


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
        assert resp.status_code == 200, resp.text
        page = resp.json()
        seen += [a["id"] for a in page["items"]]
        cursor = page["next_before"]
        if not cursor:
            break
    assert seen == [str(alert_id) for alert_id in sorted(ids[:3], reverse=True)] + [str(ids[3])]

    declines = await get(c, f"/recipients/{rid}/alerts?kind=decline")
    texts = [a["text"] for a in declines["items"]]
    assert texts[0].startswith("Апа: показатели памяти") and texts[1].startswith("Апа: в последней проверке")
    clock = (await get(c, f"/recipients/{rid}/alerts?kind=clock_drop"))["items"][0]
    assert "(6/10)" in clock["text"]
    clock_ky = (await get(c, f"/recipients/{rid}/alerts?kind=clock_drop&lang=ky"))["items"][0]
    assert "(6/10)" in clock_ky["text"] and clock_ky["text"] != clock["text"]

    overview = await get(c, f"/recipients/{rid}/overview")
    assert len(overview["unread_alerts"]) == 3 and len(overview["recent_alerts"]) == 4

    first = await c.post(f"/api/alerts/{ids[0]}/ack", headers=auth_header(MEMBER))
    assert first.status_code == 200 and first.json()["acknowledged_by"] == str(MEMBER)
    again = await c.post(f"/api/alerts/{ids[0]}/ack", headers=auth_header(OWNER))
    assert again.status_code == 200 and again.json() == first.json()
    assert (await c.post(f"/api/alerts/{ids[1]}/ack", headers=auth_header(STRANGER))).status_code == 404
    assert (await c.post(f"/api/alerts/{uuid.uuid4()}/ack", headers=auth_header(OWNER))).status_code == 404
    assert len((await get(c, f"/recipients/{rid}/overview"))["unread_alerts"]) == 2
    for query in ("limit=0", "limit=101", "kind=nope", "before=yesterday"):
        assert (
            await c.get(f"/api/recipients/{rid}/alerts?{query}", headers=auth_header(OWNER))
        ).status_code == 422


async def test_concurrent_alert_ack_uses_first_author_and_timestamp(env) -> None:
    c, url, rid, _ = env
    alert_id = (await sql(url, ALERT_SQL, r=rid, k="sos", s="critical", p="{}", t=today()))[0][0]
    path = f"/api/alerts/{alert_id}/ack"
    owner, member = await asyncio.gather(
        c.post(path, headers=auth_header(OWNER)),
        c.post(path, headers=auth_header(MEMBER)),
    )
    assert owner.status_code == member.status_code == 200
    assert owner.json() == member.json()
    row = owner.json()
    assert row["acknowledged_at"] is not None and row["acknowledged_by"] in {str(OWNER), str(MEMBER)}


async def test_overview_includes_older_unread_alerts_and_only_five_recent(env) -> None:
    c, url, rid, _ = env
    # Границу старого лимита в 20 записей пересекают только непрочитанные warning.
    await sql(
        url,
        "insert into alerts (recipient_id, kind, severity, created_at) "
        "select :r, 'decline', 'warning', cast(:t as timestamptz) - n * interval '1 minute' "
        "from generate_series(1, 21) as n",
        r=rid,
        t=today() - timedelta(hours=2),
    )
    newest = (await sql(url, ALERT_SQL, r=rid, k="geofence_return", s="info", p="{}", t=today()))[0][0]
    overview = await get(c, f"/recipients/{rid}/overview")
    assert len(overview["unread_alerts"]) == 21
    assert len(overview["recent_alerts"]) == 5
    assert overview["recent_alerts"][0]["id"] == str(newest)
    assert overview["recent_alerts"][1:] == overview["unread_alerts"][:4]


async def test_request_test(env) -> None:
    c, url, rid, device = env
    assert (await c.get("/api/device/me", headers=device)).json()["test_due"] is True
    sid = (
        await c.post("/api/device/sessions", headers=device, json={"kind": "screening", "context": {}})
    ).json()["session_id"]
    finish = f"/api/device/sessions/{sid}/finish"
    await save_screening_games(c, device, sid)
    assert (await c.post(finish, headers=device, json={"steps": SCREENING_STEPS})).status_code == 204
    assert (await get(c, f"/recipients/{rid}/overview"))["next_check_in_days"] == 28
    assert (await c.get("/api/device/me", headers=device)).json()["test_due"] is False

    now = today()
    await sql(url, "update sessions set finished_at = :t where id = :id", t=now - timedelta(days=28), id=sid)
    assert (await get(c, f"/recipients/{rid}/overview"))["next_check_in_days"] == 0
    assert (await c.get("/api/device/me", headers=device)).json()["test_due"] is True
    await sql(url, "update sessions set finished_at = :t where id = :id", t=now - timedelta(days=27), id=sid)
    assert (await get(c, f"/recipients/{rid}/overview"))["next_check_in_days"] == 1
    assert (await c.get("/api/device/me", headers=device)).json()["test_due"] is False

    resp = await c.post(f"/api/recipients/{rid}/request-test", headers=auth_header(MEMBER))
    assert resp.status_code == 200 and resp.json()["test_requested_at"]
    overview = await get(c, f"/recipients/{rid}/overview")
    assert overview["next_check_in_days"] == 0 and overview["test_requested_at"] is not None
    assert (await c.get("/api/device/me", headers=device)).json()["test_due"] is True
    # Повторный finish старой проверки и завершение ежедневного занятия просьбу не снимают.
    assert (await c.post(finish, headers=device, json={"steps": {}})).status_code == 204
    for kind, due_after in (("daily", True), ("screening", False)):
        started = await c.post("/api/device/sessions", headers=device, json={"kind": kind, "context": {}})
        assert started.status_code == 201, started.text
        sid = started.json()["session_id"]
        report = {}
        if kind == "screening":
            await save_screening_games(c, device, sid)
            report = SCREENING_STEPS
        finished = await c.post(f"/api/device/sessions/{sid}/finish", headers=device, json={"steps": report})
        assert finished.status_code == 204
        assert (await c.get("/api/device/me", headers=device)).json()["test_due"] is due_after
    overview = await get(c, f"/recipients/{rid}/overview")
    assert overview["next_check_in_days"] == 28 and overview["test_requested_at"] is None
    assert (
        await c.post(f"/api/recipients/{rid}/request-test", headers=auth_header(STRANGER))
    ).status_code == 404
    await c.patch(f"/api/recipients/{rid}", headers=auth_header(OWNER), json={"support_level": "supervised"})
    blocked = await c.post(f"/api/recipients/{rid}/request-test", headers=auth_header(OWNER))
    assert blocked.status_code == 409 and blocked.json()["code"] == "SESSIONS_DISABLED"


async def test_medication_today_and_adherence(env) -> None:
    c, url, rid, _ = env
    await sql(url, "update care_recipients set timezone = 'Asia/Bishkek' where id = :r", r=rid)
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
    await sql(url, event, m=reminder, r=rid, t=local_midnight, s="confirmed")
    for days_ago, status in ((2, "confirmed"), (3, "missed"), (10, "missed"), (12, "missed")):
        await sql(url, event, m=reminder, r=rid, t=now - timedelta(days=days_ago), s=status)
    optional = (
        await sql(
            url,
            "insert into reminders (recipient_id, kind, title, times, requires_confirmation, created_by) "
            "values (:r, 'medication', 'Витамины', array['08:00'], false, :u) returning id",
            r=rid,
            u=OWNER,
        )
    )[0][0]
    await sql(url, event, m=optional, r=rid, t=local_midnight + timedelta(minutes=1), s="confirmed")
    await sql(url, event, m=optional, r=rid, t=now - timedelta(days=4), s="confirmed")
    overview = await get(c, f"/recipients/{rid}/overview")
    assert overview["recipient"]["timezone"] == "Asia/Bishkek"
    medication = overview["medication"]
    assert [e["title"] for e in medication["today"]] == ["Эналаприл", "Витамины"]
    assert medication["adherence_7d"] == 67 and medication["adherence_30d"] == 40


async def test_overview_observations_and_morning_checkin(env) -> None:
    c, url, rid, _ = env
    now = today()
    await sql(
        url,
        "update care_recipients set checkin_enabled = true, last_checkin_at = :t where id = :r",
        r=rid,
        t=now,
    )
    last_iqcode = (
        await sql(
            url,
            "insert into questionnaires "
            "(recipient_id, kind, respondent, answers, score, valid, flags, created_at) "
            "values (:r, 'iqcode16', 'family', '{}', 3.5, true, '[\"iqcode_threshold\"]', :t) returning id",
            r=rid,
            t=now - timedelta(days=15),
        )
    )[0][0]
    for days_ago in (2, 31):
        await sql(
            url,
            "insert into journal_entries (recipient_id, author, kind, occurred_at) "
            "values (:r, :u, 'repeats_questions', :t)",
            r=rid,
            u=MEMBER,
            t=now - timedelta(days=days_ago),
        )
    overview = await get(c, f"/recipients/{rid}/overview")
    assert overview["recipient"]["checked_in_today"] is True
    observations = overview["observations"]
    assert observations["last_iqcode"]["id"] == str(last_iqcode)
    assert observations["last_iqcode"]["score"] == 3.5
    assert observations["next_questionnaire_in_days"] == 75
    assert observations["journal_counts_30d"]["repeats_questions"] == 1


async def test_overview_private_to_circle(env) -> None:
    c, _, rid, _ = env
    for path in ("overview", "index", "games", "alerts"):
        resp = await c.get(f"/api/recipients/{rid}/{path}", headers=auth_header(STRANGER))
        assert resp.status_code == 404, path
