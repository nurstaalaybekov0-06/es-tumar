"""Задача 3.12: демо-данные `seed_demo` (ТЗ 8.13) на тестовой БД."""

from __future__ import annotations

import asyncio
import json
import time as clock
import uuid
from collections import Counter
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest
from pydantic import TypeAdapter
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.api.family import dashboard, observations, signals
from app.main import create_app
from app.schemas.observations import QuestionnaireIn
from app.schemas.sessions import GameResultIn, SessionFinish
from app.scripts import seed_demo as script
from app.scripts.seed_demo import DemoResult, DemoSeedError, LocalAuthAdmin, SupabaseAuthAdmin, seed_demo
from app.services.clock.recognizer import LabelHintRecognizer
from app.services.clock.synthetic import ClockSpec, make_clock
from app.services.clock.types import ClockInput
from tests.api.conftest import client_for, make_settings
from tests.api.test_recipients import FakeStorage, create, sql
from tests.auth import auth_header, verifier

NOW = datetime(2026, 11, 30, 9, 0, tzinfo=UTC)  # 15:00 в Бишкеке
DB = tuple[async_sessionmaker[AsyncSession], str]
EMAIL = "demo@es.kg"


@pytest.fixture
async def maker(clean_db: str) -> AsyncIterator[DB]:
    engine = create_async_engine(clean_db)
    try:
        yield async_sessionmaker(engine, expire_on_commit=False), clean_db
    finally:
        await engine.dispose()


async def run(
    maker: async_sessionmaker[AsyncSession],
    reset: bool = False,
    *,
    now: datetime = NOW,
    days: int = 120,
    email: str = EMAIL,
    storage: FakeStorage | None = None,
) -> DemoResult:
    return await seed_demo(
        maker,
        email=email,
        password="x",
        days=days,
        reset=reset,
        admin=LocalAuthAdmin(),
        now=now,
        storage=storage,
    )


@pytest.mark.parametrize(("days", "hour", "minute"), [(120, 15, 0), (121, 0, 0), (180, 8, 1), (365, 23, 59)])
async def test_demo_scenario(maker: DB, days: int, hour: int, minute: int) -> None:
    sessionmaker, url = maker
    today = script.local_today(NOW)
    now = script.at(today, hour, minute)
    started = clock.monotonic()
    result = await run(sessionmaker, now=now, days=days)
    assert result.created and clock.monotonic() - started < 60
    rid = result.recipient_id

    totals = await sql(
        url, "select total, created_at from clock_tests where recipient_id = :r order by created_at", r=rid
    )
    assert [total for total, _ in totals] == [10, 10, 9, 8, 6]
    assert [(script.local_today(when) - today).days for _, when in totals] == [-118, -89, -60, -31, -2]

    alerts = await sql(url, "select kind, payload, created_at from alerts where recipient_id = :r", r=rid)
    kinds = {kind for kind, _, _ in alerts}
    assert {"decline", "clock_drop", "fall", "geofence_exit", "geofence_return", "missed_reminder"} <= kinds
    assert all(when <= now for _, _, when in alerts)
    assert {"R2", "R3"} <= {payload.get("rule") for _, payload, _ in alerts}
    by_kind = {kind: (payload, when) for kind, payload, when in alerts}
    assert by_kind["fall"][0]["response"] == "confirmed_ok"
    exit_at = by_kind["geofence_exit"][1]
    assert script.local_today(exit_at) == today - timedelta(days=3)
    assert by_kind["geofence_return"][1] - exit_at == timedelta(minutes=40)

    points = await sql(
        url, "select day, value from index_snapshots where recipient_id = :r order by day", r=rid
    )
    assert len(points) == days + 1 and points[0][0] == today - timedelta(days=days)
    assert points[-1][0] == today and 75 <= points[-1][1] <= 88, points[-1]

    iq = await sql(
        url,
        "select round(score::numeric, 2), flags from questionnaires "
        "where recipient_id = :r and kind = 'iqcode16' order by created_at",
        r=rid,
    )
    assert [float(s) for s, _ in iq] == [3.06, 3.25, 3.44]
    assert "iqcode_threshold" in iq[-1][1]

    level, stored = (
        await sql(url, "select signal_level, signals from care_recipients where id = :r", r=rid)
    )[0]
    assert level == "visit"
    statuses = {k: v["status"] for k, v in stored["sources"].items()}
    assert statuses == {"tests": "warn", "observations": "warn", "daily_life": "warn", "mood": "ok"}

    events = await sql(
        url,
        "select r.kind, e.scheduled_for, e.status, e.notified_at, e.confirmed_at, e.escalated_at "
        "from reminder_events e join reminders r on r.id = e.reminder_id where r.recipient_id = :r",
        r=rid,
    )
    for _, scheduled, status, *timestamps in events:
        assert all(scheduled <= stamp <= now for stamp in timestamps if stamp is not None)
        assert (status == "pending") == (scheduled > now)
        if status == "missed":
            assert timestamps[-1] - scheduled == timedelta(minutes=30)
    for low, high, expected in [(60, 28, 0.95), (27, 0, 0.72), (29, 0, 0.74)]:
        recent = [
            status
            for kind, when, status, *_ in events
            if kind == "medication"
            and low >= (today - script.local_today(when)).days >= high
            and status in {"confirmed", "missed"}
        ]
        assert recent.count("confirmed") / len(recent) == pytest.approx(expected, abs=0.05)

    stable = await sql(
        url,
        "select distinct local_day from game_results "
        "where recipient_id = :r and game = 'sequence' and local_day < :cutoff",
        r=rid,
        cutoff=today - timedelta(days=35),
    )
    assert len(stable) / (days - 35) == pytest.approx(0.85, abs=0.04)
    assert script.decline_z(-36) == script.decline_z(-35) == 0
    assert script.decline_z(-14) == pytest.approx(-1.08)
    assert script.decline_z(0) == pytest.approx(-1.8)


async def test_family_reads_and_seeded_relationships(maker: DB, monkeypatch: pytest.MonkeyPatch) -> None:
    sessionmaker, url = maker
    result = await run(sessionmaker)
    rid, today = result.recipient_id, script.local_today(NOW)

    class FrozenTime(datetime):
        @classmethod
        def now(cls, tz=None) -> datetime:
            return NOW.astimezone(tz)

    for module in (dashboard, observations, signals):
        monkeypatch.setattr(module, "datetime", FrozenTime)
    app = create_app(make_settings(DATABASE_URL=url))
    app.state.token_verifier = verifier()
    async with app.router.lifespan_context(app), client_for(app) as client:

        async def get(path: str = "") -> dict | list:
            suffix = f"/{path}" if path else ""
            response = await client.get(f"/api/recipients/{rid}{suffix}", headers=auth_header(result.user_id))
            assert response.status_code == 200, response.text
            return response.json()

        overview = await get("overview")
        profile = await get()
        assert (profile["display_name"], profile["full_name"], profile["birth_year"]) == (
            "Апа",
            "Бурул Демо",
            1952,
        )
        assert (profile["locale"], profile["timezone"], profile["grammatical_gender"]) == (
            "ky",
            "Asia/Bishkek",
            "f",
        )
        assert profile["education_years"] == 10 and profile["reads_writes"] and profile["wears_glasses"]
        assert profile["support_level"] == "independent"
        assert (
            profile["safe_zone_enabled"] and profile["fall_detection_enabled"] and profile["checkin_enabled"]
        )
        assert profile["safe_zone_radius_m"] == 500 and profile["checkin_deadline"] == "11:00:00"
        assert (profile["home_lat"], profile["home_lng"]) == (script.HOME_LAT, script.HOME_LNG)
        clock_id = overview["last_clock_test"]["id"]
        detail_response = await client.get(
            f"/api/clock-tests/{clock_id}?lang=ky", headers=auth_header(result.user_id)
        )
        assert detail_response.status_code == 200, detail_response.text
        details = detail_response.json()
        assert details["total"] == 6 and ClockInput.model_validate(details["raw"]).strokes
        attempts = TypeAdapter(GameResultIn)
        games = await get("games?days=120")
        assert {row["game"] for row in games} == {"sequence", "pairs", "trail", "recall", "orientation"}
        for row in games:
            game = attempts.validate_python(
                {key: row[key] for key in ("game", "metrics", "started_at", "finished_at")}
            )
            assert game.metrics.model_dump() == row["metrics"]
            assert (
                game.finished_at <= NOW
                and script.local_today(game.started_at).isoformat() == row["local_day"]
            )
        for game, key, expected in [
            ("recall", "hits", [3, 3, 3, 2, 1]),
            ("orientation", "score", [5, 5, 5, 4, 3]),
        ]:
            assert [row["metrics"][key] for row in reversed(games) if row["game"] == game] == expected
        assert (await get("signals"))["level"] == "visit"
        journal = (await get("journal"))["items"]
        assert Counter(row["kind"] for row in journal) == {
            "repeats_questions": 5,
            "left_stove_gas": 1,
            "got_lost": 1,
            "day_night": 2,
        }
        lost_at = next(
            datetime.fromisoformat(row["occurred_at"]) for row in journal if row["kind"] == "got_lost"
        )
        assert script.local_today(lost_at) == today - timedelta(days=3)

    relatives = await sql(
        url,
        "select name, is_emergency, photo_paths from relatives where recipient_id = :r order by sort_order",
        r=rid,
    )
    assert relatives == [("Нурлан", True, []), ("Айпери", False, [])]
    reminders = await sql(
        url, "select title, times, drugs from reminders where recipient_id = :r order by times", r=rid
    )
    assert reminders == [
        (
            "Эртең мененки дары",
            ["08:00"],
            [{"name": "Амлодипин", "dose": "5 мг"}, {"name": "Метформин", "dose": "500 мг"}],
        ),
        ("Суу", ["12:00"], []),
        ("Кечки дары", ["20:00"], []),
    ]
    [(start, end, message)] = await sql(
        url, "select show_from, show_until, text from family_messages where recipient_id = :r", r=rid
    )
    assert start <= NOW < end and message == "Бүгүн саат 15:00дө Айпери келет"
    scans = await sql(
        url,
        "select s.kind, s.created_at, c.last_scanned_at from id_card_scans s "
        "join id_cards c on c.id = s.card_id where c.recipient_id = :r",
        r=rid,
    )
    [(kind, scanned_at, card_scanned)] = scans
    assert kind == "view" and scanned_at == card_scanned
    assert script.local_today(scanned_at) == today - timedelta(days=20)
    pings = await sql(
        url, "select created_at from location_pings where recipient_id = :r order by created_at", r=rid
    )
    assert pings[0][0] == NOW - timedelta(hours=24) and pings[-1][0] == NOW - timedelta(minutes=10)

    rows = await sql(
        url,
        "select kind, answers, score, created_at from questionnaires "
        "where recipient_id = :r order by created_at",
        r=rid,
    )
    iqcode = []
    iadl = []
    gds = []
    adapter = TypeAdapter(QuestionnaireIn)
    for kind, answers, score, created in rows:
        if kind == "gds15":
            assert set(answers) == {str(i) for i in range(1, 16)}
            assert set(answers.values()) == {"yes", "no"} and answers["14"] == "no"
            no_scores = {1, 5, 7, 11, 13}
            assert (
                sum((answer == "no") == (int(key) in no_scores) for key, answer in answers.items()) == score
            )
            gds.append(((script.local_today(created) - today).days, score))
        else:
            record = adapter.validate_python(
                {"kind": kind, "answers": answers, **({"knows_10_years": True} if kind == "iqcode16" else {})}
            )
            if kind == "iqcode16":
                iqcode.append((script.local_today(created) - today).days)
            else:
                iadl.append(record.answers["money"])
    assert iqcode == [-118, -28, -1] and iadl == ["self", "light_help"]
    assert gds == [(-89, 2), (-2, 4)]
    speech = await sql(
        url,
        "select s.transcript, s.metrics, es.steps from speech_tests s "
        "join sessions es on es.id = s.session_id "
        "where s.recipient_id = :r and s.status = 'ok' and s.language = 'ru' order by s.created_at",
        r=rid,
    )
    assert all(
        transcript and SessionFinish(steps=steps).steps["speech"] == "done" for transcript, _, steps in speech
    )
    assert [metrics["info_units_count"] for _, metrics, _ in speech] == [10, 9, 7, 5, 3]
    assert [metrics["wpm"] for _, metrics, _ in speech] == sorted(
        [metrics["wpm"] for _, metrics, _ in speech],
        reverse=True,
    )


async def test_rerun_without_reset_keeps_data_and_reset_recreates(maker: DB) -> None:
    sessionmaker, url = maker
    first = await run(sessionmaker)
    again = await run(sessionmaker)
    assert not again.created and again.recipient_id == first.recipient_id
    before = await sql(
        url,
        "select game, local_day, metrics from game_results where recipient_id = :r order by local_day, game",
        r=first.recipient_id,
    )
    recreated = await run(sessionmaker, reset=True)
    assert recreated.created and recreated.recipient_id != first.recipient_id
    counts = await sql(url, "select count(*) from care_recipients")
    assert counts == [(1,)]
    tests = await sql(url, "select count(*) from clock_tests")
    assert tests == [(5,)]
    profiles = await sql(url, "select full_name, locale from profiles")
    assert profiles == [("Нурлан (демо)", "ru")]
    after = await sql(
        url,
        "select game, local_day, metrics from game_results where recipient_id = :r order by local_day, game",
        r=recreated.recipient_id,
    )
    assert before == after


async def test_reset_is_scoped_and_concurrent_create_is_idempotent(maker: DB) -> None:
    sessionmaker, url = maker
    runs = await asyncio.gather(run(sessionmaker), run(sessionmaker))
    assert sum(result.created for result in runs) == 1 and runs[0].recipient_id == runs[1].recipient_id
    mine = runs[0]
    other = await run(sessionmaker, email="other@es.kg")
    app = create_app(make_settings(DATABASE_URL=url))
    app.state.token_verifier = verifier()
    async with app.router.lifespan_context(app), client_for(app) as client:
        real = await create(client, user=mine.user_id, full_name="Бурул Демо")
    await sql(url, "update care_recipients set full_name = 'Другое имя' where id = :r", r=mine.recipient_id)
    await sql(url, "update profiles set locale = 'ky' where id = :u", u=mine.user_id)
    with pytest.raises(DemoSeedError, match="Storage"):
        await run(sessionmaker, reset=True, storage=FakeStorage(fail=True))
    assert (await run(sessionmaker)).recipient_id == mine.recipient_id
    storage = FakeStorage()
    recreated = await run(sessionmaker, reset=True, storage=storage)
    assert storage.deleted == [f"recipients/{mine.recipient_id}/"]
    ids = await sql(url, "select id from care_recipients")
    assert {str(rid) for (rid,) in ids} == {real["id"], str(other.recipient_id), str(recreated.recipient_id)}
    assert await sql(url, "select locale from profiles where id = :u", u=mine.user_id) == [("ky",)]


@pytest.mark.parametrize("legacy", [False, True])
async def test_supabase_admin_create(legacy: bool) -> None:
    user_id = uuid.uuid4()
    key = "fake.legacy.jwt" if legacy else "sb_secret_fake"

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.method == "POST" and request.url.path == "/auth/v1/admin/users"
        assert request.headers["apikey"] == key
        assert request.headers.get("Authorization") == (f"Bearer {key}" if legacy else None)
        assert json.loads(request.content) == {
            "email": EMAIL,
            "password": "test-password",
            "email_confirm": True,
            "user_metadata": {"full_name": "Нурлан (демо)"},
        }
        return httpx.Response(201, json={"id": str(user_id)})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        admin = SupabaseAuthAdmin("https://supabase.example/", key, client)
        assert await admin.ensure_user(" Demo@es.kg ", "test-password", "Нурлан (демо)") == user_id
        assert not client.is_closed


async def test_supabase_admin_finds_exact_existing_email() -> None:
    user_id = uuid.uuid4()
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.host == "supabase.example"
        if request.method == "POST":
            return httpx.Response(422, json={"error_code": "email_exists"})
        page = request.url.params["page"]
        seen.append(page)
        if page == "1":
            return httpx.Response(
                200,
                headers={"Link": '<https://elsewhere.example/path?page=2>; rel="next"'},
                json={"users": [{"email": f"prefix-{EMAIL}", "id": str(uuid.uuid4())}]},
            )
        return httpx.Response(200, json={"users": [{"email": EMAIL.upper(), "id": str(user_id)}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        admin = SupabaseAuthAdmin("https://supabase.example", "sb_secret_fake", client)
        assert await admin.ensure_user(EMAIL, "test-password", "Демо") == user_id
    assert seen == ["1", "2"]


@pytest.mark.parametrize("error", ["network", "validation", "malformed", "unauthorized"])
async def test_supabase_admin_reports_errors_without_secrets(
    error: str, caplog: pytest.LogCaptureFixture
) -> None:
    key, password = "sb_secret_fake", "test-password"
    secrets = f"{key} {password}"

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.method == "POST"
        if error == "network":
            raise httpx.ConnectError(secrets, request=request)
        if error == "validation":
            return httpx.Response(422, json={"error_code": "weak_password", "msg": secrets})
        if error == "malformed":
            return httpx.Response(201, text=secrets)
        return httpx.Response(401, text=secrets)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        admin = SupabaseAuthAdmin("https://supabase.example", key, client)
        with pytest.raises(DemoSeedError, match="Supabase Admin API") as exc:
            await admin.ensure_user(EMAIL, password, "Демо")
    assert all(secret not in str(exc.value) + caplog.text for secret in (key, password))
    assert LocalAuthAdmin is type(script.admin_for(make_settings(SUPABASE_URL="", SUPABASE_SECRET_KEY="")))


def test_supplied_clock_fixture_replaces_matching_synthetic(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    drawing = make_clock(ClockSpec(seed=67))
    (tmp_path / "recorded.json").write_text(drawing.model_dump_json(by_alias=True), encoding="utf-8")
    monkeypatch.setattr(script, "CLOCK_FIXTURES", tmp_path)
    monkeypatch.setattr(script, "load_recognizer", LabelHintRecognizer)
    clocks = list(script._demo_clocks())
    assert clocks[0][0] == drawing
    assert [score.total for _, score in clocks] == [10, 10, 9, 8, 6]
