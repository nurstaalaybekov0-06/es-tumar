"""Задача 5.4: карточка «Если я потерялся» и страница нашедшего.

ТЗ 8.17, 10.1, 10.4a, 12, 15.2 «Карточка».
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from io import BytesIO

import pytest
from pypdf import PdfReader
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app.config import database_connect_args
from app.i18n.id_card import ID_CARD
from app.ratelimit import limiter
from app.services.idcard import FINDER_DATA_KEEP, FOUND_NOTIFY_CARD_PER_DAY, forget_finders
from tests.api.test_location import CHATS, MEMBER, OWNER, STRANGER, Env, make_env
from tests.api.test_recipients import sql
from tests.api.test_sessions import device_for
from tests.auth import auth_header

H = auth_header(OWNER)
FULL_NAME_PART = "Асанова"  # фамилия из мастера: не должна попасть ни на страницу, ни в PDF
ADDRESS = "Бишкек, ул. Токтогула, 1"


@pytest.fixture
async def env(clean_db: str) -> AsyncIterator[Env]:
    async for e in make_env(clean_db):
        await sql(clean_db, "update care_recipients set home_address = :a where id = :r", a=ADDRESS, r=e.rid)
        yield e


async def relative(e: Env, name: str, phone: str | None = "+996 555 000 001", rid: str | None = None) -> str:
    resp = await e.c.post(
        f"/api/recipients/{rid or e.rid}/relatives",
        headers=H,
        json={"name": name, "relation": "son", "phone": phone, "consent_confirmed": True},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


async def issue(e: Env, phones: list[str], **over: object) -> dict:
    resp = await e.c.post(
        f"/api/recipients/{e.rid}/id-card",
        headers=H,
        json={"shown_name": "Апа", "phone_relative_ids": phones, **over},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


def token_of(card: dict) -> str:
    return card["found_url"].rsplit("/", 1)[1]


async def notify(e: Env, token: str, **body: object) -> int:
    resp = await e.c.post(f"/api/public/found/{token}/notify", json=body)
    return resp.status_code


async def test_issue_card_and_reissue_revokes_old_qr(env: Env) -> None:
    nurlan = await relative(env, "Нурлан")
    card = await issue(env, [nurlan])
    assert card["found_url"].startswith("http://localhost:5173/found/")
    assert len(token_of(card)) == 22  # secrets.token_urlsafe(16)
    assert card["show_memory_line"] is False and card["show_address"] is False
    # Токен в БД в открытом виде — PDF нужно скачивать повторно (ТЗ 9).
    assert (await sql(env.url, "select token from id_cards"))[0][0] == token_of(card)

    state = (await env.c.get(f"/api/recipients/{env.rid}/id-card", headers=auth_header(MEMBER))).json()
    assert state["card"]["id"] == card["id"] and state["scans"] == []

    new = await issue(env, [nurlan], shown_name="Гүлнара апа")
    assert token_of(new) != token_of(card)
    assert (await env.c.get(f"/api/public/found/{token_of(card)}")).status_code == 404
    assert (await env.c.get(f"/api/public/found/{token_of(new)}")).status_code == 200
    active = await sql(env.url, "select count(*) from id_cards where revoked_at is null")
    assert active[0][0] == 1


async def test_card_validation_and_strangers_get_404(env: Env) -> None:
    nurlan = await relative(env, "Нурлан")
    no_phone = await relative(env, "Соседка", phone=None)
    other_rid, _ = await device_for(env.c, STRANGER, display_name="Ата")
    other = await env.c.post(
        f"/api/recipients/{other_rid}/relatives",
        headers=auth_header(STRANGER),
        json={"name": "Чужой", "relation": "son", "phone": "+996 700 000 000", "consent_confirmed": True},
    )
    url = f"/api/recipients/{env.rid}/id-card"
    for phones in ([no_phone], [other.json()["id"]], [nurlan, no_phone]):
        resp = await env.c.post(url, headers=H, json={"shown_name": "Апа", "phone_relative_ids": phones})
        assert resp.status_code == 422, phones
    for body in (
        {"shown_name": "Апа", "phone_relative_ids": []},
        {"shown_name": "Апа", "phone_relative_ids": [nurlan, nurlan]},
        {"shown_name": "Апа", "phone_relative_ids": [nurlan, str(uuid.uuid4()), str(uuid.uuid4())]},
        {"shown_name": "  ", "phone_relative_ids": [nurlan]},
        {"shown_name": "Апа", "phone_relative_ids": [nurlan], "show_address": "yes"},
    ):
        assert (await env.c.post(url, headers=H, json=body)).status_code == 422, body

    card = await issue(env, [nurlan])
    s = auth_header(STRANGER)
    assert (await env.c.get(url, headers=s)).status_code == 404
    assert (await env.c.get(f"{url}.pdf", headers=s)).status_code == 404
    body = {"shown_name": "Апа", "phone_relative_ids": [nurlan]}
    assert (await env.c.post(url, headers=s, json=body)).status_code == 404
    assert (await env.c.delete(f"/api/id-cards/{card['id']}", headers=s)).status_code == 404
    assert (await env.c.delete(f"/api/id-cards/{uuid.uuid4()}", headers=H)).status_code == 404


async def test_found_page_shows_only_name_and_phones_and_logs_view_without_telegram(env: Env) -> None:
    nurlan = await relative(env, "Нурлан")
    card = await issue(env, [nurlan])
    resp = await env.c.get(f"/api/public/found/{token_of(card)}")
    assert resp.status_code == 200, resp.text
    assert resp.headers["x-robots-tag"] == "noindex, nofollow"
    assert resp.headers["cache-control"] == "no-store"
    assert resp.json() == {
        "shown_name": "Апа",
        "grammatical_gender": "f",
        "phones": [{"name": "Нурлан", "relation": "son", "phone": "+996 555 000 001"}],
        "show_memory_line": False,
        "address": None,
    }
    assert FULL_NAME_PART not in resp.text and ADDRESS not in resp.text
    assert env.telegram.sent == [] and await env.alerts() == []
    scans = await sql(env.url, "select kind from id_card_scans")
    assert [row[0] for row in scans] == ["view"]
    history = (await env.c.get(f"/api/recipients/{env.rid}/id-card", headers=H)).json()
    assert [scan["kind"] for scan in history["scans"]] == ["view"]
    assert history["card"]["last_scanned_at"] is not None

    # Адрес — только если семья включила.
    shown = await issue(env, [nurlan], show_address=True, show_memory_line=True)
    body = (await env.c.get(f"/api/public/found/{token_of(shown)}")).json()
    assert body["address"] == ADDRESS and body["show_memory_line"] is True


async def test_notify_with_point_raises_lost_found_and_telegram_with_location(env: Env) -> None:
    card = await issue(env, [await relative(env, "Нурлан")])
    status = await notify(
        env,
        token_of(card),
        lat=42.8746,
        lng=74.5698,
        accuracy=15,
        finder_phone="+996 700 123 456",
        message="Мы у ЦУМа",
    )
    assert status == 201
    [(kind, severity, payload)] = await env.alerts()
    assert (kind, severity) == ("lost_found", "critical")
    assert payload["lat"] == 42.8746 and payload["card_id"] == card["id"]
    # Телефон и сообщение нашедшего — только в истории сканирований (30 дней), не в тревоге.
    assert "finder_phone" not in payload and "message" not in payload
    text = env.telegram.first(CHATS[OWNER])
    assert "+996 700 123 456" in text and "Мы у ЦУМа" in text and "42.87460, 74.56980" in text
    assert (CHATS[OWNER], 42.8746, 74.5698, 15) in env.telegram.locations
    # Точка постороннего не попадает в трек близкого.
    assert (await sql(env.url, "select count(*) from location_pings"))[0][0] == 0
    scan = await sql(env.url, "select kind, finder_phone, message, accuracy_m from id_card_scans")
    assert scan == [("notify", "+996 700 123 456", "Мы у ЦУМа", 15)]
    # `lost_found` — сильный сигнал: «Рекомендуем визит к врачу» (ТЗ 8.24.2).
    level = await sql(env.url, "select signal_level from care_recipients where id = :r", r=env.rid)
    assert level[0][0] == "visit"


async def test_notify_without_point_still_works(env: Env) -> None:
    card = await issue(env, [await relative(env, "Нурлан")])
    assert await notify(env, token_of(card)) == 201
    assert [a[:2] for a in await env.alerts()] == [("lost_found", "critical")]
    text = env.telegram.first(CHATS[OWNER])
    assert "координаты не переданы" in text and "не указан" in text
    assert env.telegram.locations == []
    assert await notify(env, token_of(card), lat=42.0) == 422  # координаты только парой


async def test_notify_rate_limits_per_ip_and_per_card(env: Env) -> None:
    card = await issue(env, [await relative(env, "Нурлан")])
    token = token_of(card)
    assert [await notify(env, token) for _ in range(5)] == [201] * 5
    resp = await env.c.post(f"/api/public/found/{token}/notify", json={})
    assert resp.status_code == 429 and int(resp.headers["retry-after"]) >= 1
    assert len(await env.alerts()) == 5

    # Сутки на карточку: 20 сообщений с разных IP — дальше 429.
    other = await issue(env, [await relative(env, "Айпери")])
    await sql(
        env.url,
        "insert into id_card_scans (card_id, kind, created_at) "
        "select :c, 'notify', now() - interval '1 hour' from generate_series(1, :n)",
        c=other["id"],
        n=FOUND_NOTIFY_CARD_PER_DAY,
    )
    limiter.reset()
    assert await notify(env, token_of(other)) == 429
    await sql(env.url, "update id_card_scans set created_at = now() - interval '25 hours'")
    assert await notify(env, token_of(other)) == 201


async def test_found_view_rate_limit_and_unknown_tokens(env: Env) -> None:
    card = await issue(env, [await relative(env, "Нурлан")])
    for _ in range(59):
        assert (await env.c.get(f"/api/public/found/{token_of(card)}")).status_code == 200
    assert (await env.c.get("/api/public/found/not-a-token")).status_code == 404
    assert (await env.c.get(f"/api/public/found/{token_of(card)}")).status_code == 429
    assert (await sql(env.url, "select count(*) from id_card_scans"))[0][0] == 59


async def test_revoked_card_page_and_notify_are_404(env: Env) -> None:
    card = await issue(env, [await relative(env, "Нурлан")])
    resp = await env.c.delete(f"/api/id-cards/{card['id']}", headers=auth_header(MEMBER))
    assert resp.status_code == 204
    assert (await env.c.delete(f"/api/id-cards/{card['id']}", headers=H)).status_code == 204
    assert (await env.c.get(f"/api/public/found/{token_of(card)}")).status_code == 404
    assert await notify(env, token_of(card)) == 404
    state = (await env.c.get(f"/api/recipients/{env.rid}/id-card", headers=H)).json()
    assert state["card"] is None
    assert (await env.c.get(f"/api/recipients/{env.rid}/id-card.pdf", headers=H)).status_code == 404
    assert env.telegram.sent == []


def pdf_text(data: bytes) -> str:
    return "\n".join(page.extract_text() for page in PdfReader(BytesIO(data)).pages)


async def test_pdf_has_both_languages_qr_name_and_phones_but_no_surname(env: Env) -> None:
    nurlan = await relative(env, "Нурлан")
    aiperi = await relative(env, "Айпери", "+996 555 000 002")
    card = await issue(env, [nurlan, aiperi], shown_name="Өмүр апа")
    resp = await env.c.get(f"/api/recipients/{env.rid}/id-card.pdf", headers=auth_header(MEMBER))
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "application/pdf"
    assert resp.content.startswith(b"%PDF")
    reader = PdfReader(BytesIO(resp.content))
    assert len(reader.pages) == 1
    width, height = reader.pages[0].mediabox.width, reader.pages[0].mediabox.height
    assert (round(float(width)), round(float(height))) == (595, 842)  # A4
    text = pdf_text(resp.content)
    for part in ("Өмүр апа", "Нурлан: +996 555 000 001", "Айпери: +996 555 000 002"):
        assert part in text
    for letter in "ңөү":
        assert letter in text.lower()
    assert ID_CARD["ky"]["help"] in text and ID_CARD["ru"]["help"] in text
    assert FULL_NAME_PART not in text and ADDRESS not in text
    assert ID_CARD["ru"]["memory"] not in text  # строка о памяти выключена по умолчанию
    # Язык близкого (ky) — первым; `lang=ru` меняет порядок.
    assert text.index(ID_CARD["ky"]["title"]) < text.index(ID_CARD["ru"]["title"])
    ru = pdf_text((await env.c.get(f"/api/recipients/{env.rid}/id-card.pdf?lang=ru", headers=H)).content)
    assert ru.index(ID_CARD["ru"]["title"]) < ru.index(ID_CARD["ky"]["title"])

    await issue(env, [nurlan], show_memory_line=True)
    memory = pdf_text((await env.c.get(f"/api/recipients/{env.rid}/id-card.pdf", headers=H)).content)
    assert ID_CARD["ru"]["memory"] in memory and "Айпери" not in memory
    assert card["id"]  # старая карточка отозвана, PDF — по новой


async def test_finder_phone_and_message_are_forgotten_after_30_days(env: Env) -> None:
    card = await issue(env, [await relative(env, "Нурлан")])
    assert await notify(env, token_of(card), finder_phone="+996 700 123 456", message="Мы у ЦУМа") == 201
    assert await notify(env, token_of(card), finder_phone="+996 700 000 000") == 201
    now = datetime.now(UTC)
    await sql(
        env.url,
        "update id_card_scans set created_at = :t where finder_phone = '+996 700 123 456'",
        t=now - FINDER_DATA_KEEP - timedelta(hours=1),
    )
    engine = create_async_engine(env.url, connect_args=database_connect_args(env.url))
    async with AsyncSession(engine) as session:
        assert await forget_finders(session, now) == 1
        await session.commit()
    await engine.dispose()
    rows = await sql(env.url, "select finder_phone, message from id_card_scans order by id")
    assert rows == [(None, None), ("+996 700 000 000", None)]


def test_id_card_texts_keys_match_and_are_respectful() -> None:
    assert ID_CARD["ru"].keys() == ID_CARD["ky"].keys()
    forbidden = ("деменц", "альцгеймер", "болезн", "больн", "диагноз")
    for texts in ID_CARD.values():
        for value in texts.values():
            assert not any(word in value.lower() for word in forbidden), value
