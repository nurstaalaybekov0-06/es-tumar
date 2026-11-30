"""Задача 3.4: опросники семьи и дневник наблюдений (ТЗ 8.15, 10.3, 15.2 «Наблюдения»)."""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from unittest.mock import Mock

import httpx
import pytest

from app.api.family import observations
from app.main import create_app
from app.models.enums import JOURNAL_KINDS
from app.services.observations.config import IADL_AREAS
from tests.api.conftest import client_for
from tests.api.test_recipients import FakeStorage, add_member, create, sql
from tests.auth import auth_header, verifier
from tests.conftest import make_settings

OWNER = uuid.uuid4()
MEMBER = uuid.uuid4()
STRANGER = uuid.uuid4()


@pytest.fixture
async def env(clean_db: str) -> AsyncIterator[tuple[httpx.AsyncClient, str, str]]:
    app = create_app(make_settings(DATABASE_URL=clean_db))
    app.state.token_verifier = verifier()
    app.state.storage = FakeStorage()
    async with app.router.lifespan_context(app), client_for(app) as c:
        rid = (await create(c, OWNER))["id"]
        await add_member(clean_db, rid, MEMBER)
        for user, name in ((OWNER, "Айгуль"), (MEMBER, "Бакыт")):
            await sql(clean_db, "insert into profiles (id, full_name) values (:u, :n)", u=user, n=name)
        yield c, clean_db, rid


def iq(values: list[int | str]) -> dict:
    return {
        "kind": "iqcode16",
        "knows_10_years": True,
        "answers": {str(i + 1): v for i, v in enumerate(values)},
    }


def iadl(**changes: str) -> dict:
    return {"kind": "iadl8", "answers": {**dict.fromkeys(IADL_AREAS, "self"), **changes}}


async def post_q(c: httpx.AsyncClient, rid: str, body: dict, user: uuid.UUID = OWNER) -> httpx.Response:
    return await c.post(f"/api/recipients/{rid}/questionnaires", headers=auth_header(user), json=body)


# --- опросники ---------------------------------------------------------------------------------------


async def test_iqcode_requires_knowing_person_10_years(env) -> None:
    c, _, rid = env
    body = iq([3] * 16)
    missing = {k: v for k, v in body.items() if k != "knows_10_years"}
    assert (await post_q(c, rid, missing)).status_code == 422
    for invalid in (False, None, 1, "true"):
        assert (await post_q(c, rid, body | {"knows_10_years": invalid})).status_code == 422
    assert (await post_q(c, rid, body)).status_code == 201


async def test_iqcode_scored_and_flagged(env) -> None:
    c, url, rid = env
    resp = await post_q(c, rid, iq([3] * 11 + [4] * 5))
    assert resp.status_code == 201, resp.text
    out = resp.json()
    assert out["kind"] == "iqcode16" and out["respondent"] == "family"
    assert out["valid"] is True and out["score"] == pytest.approx(3.3125)
    assert out["flags"] == ["iqcode_threshold"]
    assert out["answered_by"] == str(OWNER) and out["answered_by_name"] == "Айгуль"
    stored = await sql(url, "select answered_by, answers->>'16', valid from questionnaires")
    assert stored == [(OWNER, "4", True)]


async def test_iqcode_too_many_dont_know_is_invalid(env) -> None:
    c, _, rid = env
    out = (await post_q(c, rid, iq(["dk"] * 4 + [5] * 12))).json()
    assert out["valid"] is False and out["score"] is None and out["flags"] == []


async def test_iqcode_rise_compares_only_same_relative(env) -> None:
    c, _, rid = env
    assert (await post_q(c, rid, iq([3] * 16))).json()["flags"] == []  # 3.0 — Айгуль
    # Бакыт отвечает впервые: роста нет, хотя его 3.5 выше прошлого ответа Айгуль.
    assert (await post_q(c, rid, iq([3] * 8 + [4] * 8), MEMBER)).json()["flags"] == ["iqcode_threshold"]
    # Недействительный опросник Айгуль не становится точкой сравнения.
    assert (await post_q(c, rid, iq(["dk"] * 5 + [1] * 11))).json()["valid"] is False
    assert (await post_q(c, rid, iq([3] * 12 + [4] * 4))).json()["flags"] == ["iqcode_rise"]  # 3.25


async def test_iadl_counts_and_detects_loss(env) -> None:
    c, _, rid = env
    first = (await post_q(c, rid, iadl(cooking="never"))).json()
    assert first["score"] == 7 and first["valid"] is True and first["flags"] == []
    # Другой родственник: потеря считается относительно последнего опросника о человеке.
    second = (
        await post_q(c, rid, iadl(cooking="never", money="light_help", medication="full_help"), MEMBER)
    ).json()
    assert second["score"] == 5
    assert second["flags"] == ["iadl_loss:medication", "iadl_loss:money"]
    third = (await post_q(c, rid, iadl(cooking="never", money="light_help", medication="full_help"))).json()
    assert third["flags"] == []  # уже не «сам(а)» в прошлый раз — новой потери нет


@pytest.mark.parametrize(
    ("baseline", "changed", "flag"),
    [
        (iq([3] * 16), iq([3] * 12 + [4] * 4), "iqcode_rise"),
        (iadl(), iadl(money="light_help"), "iadl_loss:money"),
    ],
    ids=["iqcode", "iadl"],
)
async def test_concurrent_questionnaires_use_history_order(
    env, monkeypatch: pytest.MonkeyPatch, baseline: dict, changed: dict, flag: str
) -> None:
    c, _, rid = env
    clock = Mock(wraps=datetime)
    clock.now.return_value = datetime.now(UTC)
    monkeypatch.setattr(observations, "datetime", clock)

    first = await post_q(c, rid, baseline)
    assert first.status_code == 201, first.text
    concurrent = await asyncio.gather(post_q(c, rid, changed), post_q(c, rid, changed))
    assert all(response.status_code == 201 for response in concurrent), [r.text for r in concurrent]

    resp = await c.get(f"/api/recipients/{rid}/questionnaires", headers=auth_header(OWNER))
    assert resp.status_code == 200, resp.text
    history = resp.json()
    assert len(history) == 3 and history[-1]["id"] == first.json()["id"]
    assert [row["flags"] for row in history] == [[], [flag], []]
    newest, middle, oldest = (datetime.fromisoformat(row["created_at"]) for row in history)
    assert newest > middle > oldest


@pytest.mark.parametrize(
    "body",
    [
        {"kind": "gds15", "answers": {}},
        {"kind": "unknown", "answers": {}},
        {**iq([3] * 15 + [3]), "answers": {str(i): 3 for i in range(1, 16)}},  # нет пункта 16
        {**iq([3] * 16), "answers": {**iq([3] * 16)["answers"], "17": 3}},
        iq([3] * 15 + [6]),
        iq([3] * 15 + [0]),
        iq([3] * 15 + [True]),
        iq([3] * 15 + ["3"]),
        iq([3] * 15 + [3.5]),
        iq([3] * 15 + [None]),
        {**iq([3] * 16), "extra": 1},
        iadl(money="sometimes"),
        {**iadl(), "knows_10_years": "false"},
        {"kind": "iadl8", "answers": dict.fromkeys(IADL_AREAS[:-1], "self")},
        {"kind": "iadl8", "answers": {**dict.fromkeys(IADL_AREAS, "self"), "car": "self"}},
    ],
)
async def test_questionnaire_validation(env, body: dict) -> None:
    c, url, rid = env
    assert (await post_q(c, rid, body)).status_code == 422
    assert await sql(url, "select count(*) from questionnaires") == [(0,)]


async def test_list_filter_and_detail(env) -> None:
    c, _, rid = env
    await post_q(c, rid, iq([3] * 16))
    await post_q(c, rid, iadl())
    values: list[int | str] = [3] * 16
    values[1], values[13], values[2] = 4, 5, "dk"
    last = (await post_q(c, rid, iq(values), MEMBER)).json()

    every = (await c.get(f"/api/recipients/{rid}/questionnaires", headers=auth_header(MEMBER))).json()
    assert [q["kind"] for q in every] == ["iqcode16", "iadl8", "iqcode16"]  # новые сверху
    iq_only = (
        await c.get(f"/api/recipients/{rid}/questionnaires?kind=iqcode16", headers=auth_header(OWNER))
    ).json()
    assert [q["answered_by_name"] for q in iq_only] == ["Бакыт", "Айгуль"]
    bad = await c.get(f"/api/recipients/{rid}/questionnaires?kind=nope", headers=auth_header(OWNER))
    assert bad.status_code == 422

    ru = (await c.get(f"/api/questionnaires/{last['id']}?lang=ru", headers=auth_header(OWNER))).json()
    assert [i["key"] for i in ru["items"]] == [str(i) for i in range(1, 17)]
    assert ru["items"][2]["answer"] == "dk" and ru["items"][1]["answer"] == 4
    assert ru["items"][1]["text"] == "Помнит, что произошло недавно"
    assert ru["worse"] == ["Помнит, что произошло недавно", "Справляется с денежными делами (пенсия, банк)"]
    assert ru["summary"] == "Существенных изменений не отмечено"
    ky = (await c.get(f"/api/questionnaires/{last['id']}?lang=ky", headers=auth_header(OWNER))).json()
    assert ky["items"][1]["text"] != ru["items"][1]["text"] and ky["summary"] != ru["summary"]

    iadl_row = next(q for q in every if q["kind"] == "iadl8")
    detail = (await c.get(f"/api/questionnaires/{iadl_row['id']}", headers=auth_header(OWNER))).json()
    assert [i["key"] for i in detail["items"]] == list(IADL_AREAS)
    assert detail["items"][-1] == {"key": "money", "text": "Деньги", "answer": "self"}
    assert detail["summary"] == "Справляется сам(а): 8 из 8"


async def test_questionnaires_are_private_to_circle(env) -> None:
    c, _, rid = env
    qid = (await post_q(c, rid, iq([3] * 16))).json()["id"]
    stranger = auth_header(STRANGER)
    assert (await c.get(f"/api/recipients/{rid}/questionnaires", headers=stranger)).status_code == 404
    assert (await post_q(c, rid, iq([3] * 16), STRANGER)).status_code == 404
    assert (await c.get(f"/api/questionnaires/{qid}", headers=stranger)).status_code == 404
    assert (await c.get(f"/api/questionnaires/{uuid.uuid4()}", headers=auth_header(OWNER))).status_code == 404


# --- дневник -----------------------------------------------------------------------------------------


async def post_j(c: httpx.AsyncClient, rid: str, body: dict, user: uuid.UUID = OWNER) -> httpx.Response:
    return await c.post(f"/api/recipients/{rid}/journal", headers=auth_header(user), json=body)


async def test_journal_one_tap_entry(env) -> None:
    c, _, rid = env
    before = datetime.now(UTC)
    resp = await post_j(c, rid, {"kind": "repeats_questions"})
    assert resp.status_code == 201, resp.text
    out = resp.json()
    assert out["kind"] == "repeats_questions" and out["group"] == "memory"
    assert before - timedelta(seconds=5) <= datetime.fromisoformat(out["occurred_at"]) <= datetime.now(UTC)
    assert out["note"] is None and out["author"] == str(OWNER) and out["author_name"] == "Айгуль"
    assert out["can_delete"] is True


async def test_journal_entry_with_time_and_note(env) -> None:
    c, url, rid = env
    when = (datetime.now(UTC) - timedelta(days=2)).replace(microsecond=0)
    body = {"kind": "got_lost", "occurred_at": when.isoformat(), "note": "  Не нашла дорогу от рынка  "}
    out = (await post_j(c, rid, body, MEMBER)).json()
    assert datetime.fromisoformat(out["occurred_at"]) == when
    assert out["note"] == "Не нашла дорогу от рынка" and out["group"] == "safety"
    blank = (await post_j(c, rid, {"kind": "other", "note": "   "})).json()
    assert blank["note"] is None
    assert len(await sql(url, "select id from journal_entries")) == 2


async def test_journal_note_accepts_500_characters_after_trimming(env) -> None:
    c, url, rid = env
    note = "ө" * 500
    resp = await post_j(c, rid, {"kind": "other", "note": f" \t{note}\n "})
    assert resp.status_code == 201, resp.text
    assert resp.json()["note"] == note
    assert await sql(url, "select note from journal_entries") == [(note,)]


@pytest.mark.parametrize(
    "body",
    [
        {"kind": "dance"},
        {"kind": "fall", "note": "x" * 501},
        {"kind": "fall", "note": "a\x00b"},
        {"kind": "fall", "occurred_at": "2026-01-01T10:00:00"},  # без часового пояса
        {"kind": "fall", "occurred_at": "not a date"},
        {"kind": "fall", "occurred_at": 1_796_054_400},
        {"kind": "fall", "note": 1},
        {"kind": "fall", "extra": True},
    ],
)
async def test_journal_validation(env, body: dict) -> None:
    c, _, rid = env
    assert (await post_j(c, rid, body)).status_code == 422


async def test_journal_rejects_future_and_too_old_dates(env) -> None:
    c, _, rid = env
    now = datetime.now(UTC)
    for moment in (now + timedelta(minutes=10), now - timedelta(days=366)):
        resp = await post_j(c, rid, {"kind": "fall", "occurred_at": moment.isoformat()})
        assert resp.status_code == 422
        assert resp.json()["code"] == "INVALID_OCCURRED_AT"
    assert (
        await post_j(c, rid, {"kind": "fall", "occurred_at": (now + timedelta(minutes=2)).isoformat()})
    ).status_code == 201


async def test_journal_feed_counts_filter_and_pages(env) -> None:
    c, _, rid = env
    now = datetime.now(UTC).replace(microsecond=0)
    same = (now - timedelta(hours=3)).isoformat()
    for _ in range(3):  # три записи на одно и то же время — граница страницы не теряет записи
        await post_j(c, rid, {"kind": "repeats_questions", "occurred_at": same})
    await post_j(c, rid, {"kind": "fall", "occurred_at": (now - timedelta(days=1)).isoformat()}, MEMBER)
    await post_j(c, rid, {"kind": "fall", "occurred_at": (now - timedelta(days=40)).isoformat()})

    h = auth_header(MEMBER)
    first = (await c.get(f"/api/recipients/{rid}/journal?limit=2", headers=h)).json()
    assert first["counts_30d"]["repeats_questions"] == 3 and first["counts_30d"]["fall"] == 1
    assert set(first["counts_30d"]) == set(JOURNAL_KINDS) and first["counts_30d"]["got_lost"] == 0
    seen = [e["id"] for e in first["items"]]
    cursor = first["next_before"]
    while cursor:
        page = (
            await c.get(f"/api/recipients/{rid}/journal", params={"limit": 2, "before": cursor}, headers=h)
        ).json()
        seen += [e["id"] for e in page["items"]]
        cursor = page["next_before"]
    assert len(seen) == len(set(seen)) == 5

    falls = (await c.get(f"/api/recipients/{rid}/journal?kind=fall", headers=h)).json()
    assert [e["kind"] for e in falls["items"]] == ["fall", "fall"] and falls["next_before"] is None
    assert [e["author_name"] for e in falls["items"]] == ["Бакыт", "Айгуль"]
    assert [e["can_delete"] for e in falls["items"]] == [True, False]  # участник удаляет только своё

    for query in (
        "limit=0",
        "limit=101",
        "kind=dance",
        "before=yesterday",
        "before=2026-11-30T10:00:00Z~",
        "before=0001-01-01T00:00:00%2B01:00",
    ):
        assert (await c.get(f"/api/recipients/{rid}/journal?{query}", headers=h)).status_code == 422


async def test_journal_counts_within_last_30_days(env, monkeypatch: pytest.MonkeyPatch) -> None:
    c, _, rid = env
    now = datetime.now(UTC)
    clock = Mock(wraps=datetime)
    clock.now.return_value = now
    monkeypatch.setattr(observations, "datetime", clock)
    for moment in (
        now - timedelta(days=30, microseconds=1),
        now - timedelta(days=30),
        now,
        now + timedelta(minutes=2),
    ):
        resp = await post_j(c, rid, {"kind": "fall", "occurred_at": moment.isoformat()})
        assert resp.status_code == 201, resp.text

    resp = await c.get(f"/api/recipients/{rid}/journal", headers=auth_header(OWNER))
    assert resp.status_code == 200, resp.text
    assert len(resp.json()["items"]) == 4 and resp.json()["counts_30d"]["fall"] == 2


async def test_journal_delete_author_or_owner(env) -> None:
    c, _, rid = env
    by_owner = (await post_j(c, rid, {"kind": "fall"})).json()["id"]
    by_member = (await post_j(c, rid, {"kind": "day_night"}, MEMBER)).json()["id"]
    other = (await post_j(c, rid, {"kind": "mood_change"}, MEMBER)).json()["id"]

    resp = await c.delete(f"/api/journal/{by_owner}", headers=auth_header(MEMBER))
    assert resp.status_code == 403 and resp.json()["code"] == "AUTHOR_OR_OWNER_ONLY"
    assert (await c.delete(f"/api/journal/{by_owner}", headers=auth_header(STRANGER))).status_code == 404
    assert (await c.delete(f"/api/journal/{by_member}", headers=auth_header(MEMBER))).status_code == 204
    assert (await c.delete(f"/api/journal/{other}", headers=auth_header(OWNER))).status_code == 204
    assert (await c.delete(f"/api/journal/{other}", headers=auth_header(OWNER))).status_code == 404
    assert (await c.delete(f"/api/journal/{uuid.uuid4()}", headers=auth_header(OWNER))).status_code == 404
    left = (await c.get(f"/api/recipients/{rid}/journal", headers=auth_header(OWNER))).json()["items"]
    assert [e["id"] for e in left] == [by_owner]


async def test_concurrent_journal_deletion_only_succeeds_once(env) -> None:
    c, _, rid = env
    entry = await post_j(c, rid, {"kind": "fall"}, MEMBER)
    assert entry.status_code == 201, entry.text
    path = f"/api/journal/{entry.json()['id']}"
    results = await asyncio.gather(*(c.delete(path, headers=auth_header(user)) for user in (MEMBER, OWNER)))
    assert sorted(response.status_code for response in results) == [204, 404]


async def test_journal_is_private_to_circle(env) -> None:
    c, _, rid = env
    stranger = auth_header(STRANGER)
    assert (await c.get(f"/api/recipients/{rid}/journal", headers=stranger)).status_code == 404
    assert (await post_j(c, rid, {"kind": "fall"}, STRANGER)).status_code == 404
