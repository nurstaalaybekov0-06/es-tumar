"""`GET /recipients/{rid}/report.pdf` на демо-данных за 120 дней (ТЗ 8.11, 15.2 «PDF»)."""

from __future__ import annotations

import time
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from io import BytesIO

import pytest
from pypdf import PdfReader
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.api.family import report
from app.main import create_app
from app.scripts.seed_demo import LocalAuthAdmin, seed_demo
from tests.api.conftest import client_for, make_settings
from tests.api.test_recipients import STRANGER
from tests.auth import auth_header, verifier

NOW = datetime(2026, 11, 30, 9, 0, tzinfo=UTC)


class FrozenTime(datetime):
    @classmethod
    def now(cls, tz=None) -> datetime:
        return NOW.astimezone(tz)


@pytest.fixture
async def demo(clean_db: str, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[tuple]:
    engine = create_async_engine(clean_db)
    maker = async_sessionmaker[AsyncSession](engine, expire_on_commit=False)
    result = await seed_demo(
        maker, email="demo@es.kg", password="x", days=120, reset=False, admin=LocalAuthAdmin(), now=NOW
    )
    monkeypatch.setattr(report, "datetime", FrozenTime)
    app = create_app(make_settings(DATABASE_URL=clean_db))
    app.state.token_verifier = verifier()
    try:
        async with app.router.lifespan_context(app), client_for(app) as client:
            yield client, result
    finally:
        await engine.dispose()


def pdf_text(data: bytes) -> str:
    return "\n".join(page.extract_text() for page in PdfReader(BytesIO(data)).pages)


async def test_report_on_demo_data(demo: tuple) -> None:
    client, result = demo
    url = f"/api/recipients/{result.recipient_id}/report.pdf"
    headers = auth_header(result.user_id)

    started = time.monotonic()
    resp = await client.get(f"{url}?days=120", headers=headers)
    assert time.monotonic() - started < 10
    assert resp.status_code == 200, resp.text
    assert resp.headers["content-type"] == "application/pdf"
    assert resp.headers["cache-control"] == "no-store"
    assert len(resp.content) > 20_000
    text = pdf_text(resp.content)
    first = PdfReader(BytesIO(resp.content)).pages[0].extract_text()
    assert "Эс" in first and "Бурул Демо" in first and "1952" in first
    assert "Не являются медицинским диагнозом" in first
    assert "3.44" in first  # последний Short IQCODE
    for section in (
        "1. События",
        "2. Индекс",
        "3. Тест",
        "4. Ориентация",
        "5. Речь",
        "6. Ежедневные",
        "7. Наблюдения",
        "8. Лекарства",
        "9. Методика",
    ):
        assert section in text, section
    assert "Возможное падение" in text and "Выход за безопасную зону" in text

    ky = await client.get(f"{url}?lang=ky", headers=headers)
    assert ky.status_code == 200
    ky_text = pdf_text(ky.content)
    assert "Эс" in ky_text
    for letter in "ңөү":
        assert letter in ky_text


async def test_report_validation_and_strangers(demo: tuple) -> None:
    client, result = demo
    url = f"/api/recipients/{result.recipient_id}/report.pdf"
    assert (await client.get(url, headers=auth_header(STRANGER))).status_code == 404
    for bad in ("days=3", "days=400", "lang=en"):
        assert (await client.get(f"{url}?{bad}", headers=auth_header(result.user_id))).status_code == 422
