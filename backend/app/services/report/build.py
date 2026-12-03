"""Отчёт для врача целиком: сбор данных из БД и вёрстка PDF в пуле потоков (ТЗ 8.11).

Один вход для кабинета семьи, ссылки врача и Telegram `/report`.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.i18n.findings import Lang
from app.models import CareRecipient
from app.services.pdf.report import render_report
from app.services.report.data import collect_report


async def build_report_pdf(
    session: AsyncSession, recipient: CareRecipient, days: int, lang: Lang, now: datetime
) -> bytes:
    data = await collect_report(session, recipient, days, lang, now)
    return await run_in_threadpool(render_report, data)


def report_filename(now: datetime) -> str:
    return f"es-report-{now:%Y-%m-%d}.pdf"
