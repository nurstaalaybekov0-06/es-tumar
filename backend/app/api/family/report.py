"""PDF-отчёт для врача из кабинета семьи (ТЗ 8.11, 10.4; задача 6.1). Чужое — 404."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Query, Response

from app.api.deps import Member, Session
from app.errors import ErrorResponse, not_found
from app.i18n.findings import Lang
from app.models import CareRecipient
from app.services.report import config
from app.services.report.build import build_report_pdf, report_filename

router = APIRouter(tags=["report"])
NO_STORE = {"Cache-Control": "no-store"}


@router.get(
    "/recipients/{rid}/report.pdf",
    response_class=Response,
    responses={
        200: {"content": {"application/pdf": {}}, "description": "Отчёт для врача"},
        404: {"model": ErrorResponse, "description": "Подопечный не найден"},
    },
)
async def report_pdf(
    member: Member,
    session: Session,
    days: Annotated[int, Query(ge=config.MIN_DAYS, le=config.MAX_DAYS)] = config.DEFAULT_DAYS,
    lang: Lang = "ru",
) -> Response:
    """Отчёт за последние `days` дней: сводка на первой странице и разделы 8.11."""
    recipient = await session.get(CareRecipient, member.recipient_id)
    if recipient is None:
        raise not_found()
    now = datetime.now(UTC)
    pdf = await build_report_pdf(session, recipient, days, lang, now)
    filename = report_filename(now)
    return Response(
        pdf,
        media_type="application/pdf",
        headers={**NO_STORE, "Content-Disposition": f'attachment; filename="{filename}"'},
    )
