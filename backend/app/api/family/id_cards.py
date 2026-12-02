"""Карточка «Если я потерялся» в кабинете (ТЗ 8.17, 10.4a; задача 5.4). Чужое — 404."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Request, Response
from sqlalchemy import select
from starlette.concurrency import run_in_threadpool

from app.api.deps import CurrentUser, Member, Session
from app.errors import AppError, ErrorResponse, not_found
from app.i18n.findings import Lang
from app.middleware import MAX_JSON_BODY, BodySizeLimitRoute
from app.models import CareCircleMember, CareRecipient, IdCard
from app.schemas.id_cards import IdCardIn, IdCardOut, IdCardScanOut, IdCardState
from app.services.idcard import active_card, found_url, issue_card, phone_relatives, scan_history
from app.services.location import lock_recipient
from app.services.pdf.id_card import CardPrint, render_id_card

router = APIRouter(tags=["id-card"], route_class=BodySizeLimitRoute)
NO_STORE = {"Cache-Control": "no-store"}


def _card_out(card: IdCard, request: Request) -> IdCardOut:
    return IdCardOut(
        id=card.id,
        found_url=found_url(request.app.state.settings.PUBLIC_FRONTEND_URL, card.token),
        shown_name=card.shown_name,
        phone_relative_ids=list(card.phone_relative_ids),
        show_memory_line=card.show_memory_line,
        show_address=card.show_address,
        created_at=card.created_at,
        last_scanned_at=card.last_scanned_at,
    )


@router.get("/recipients/{rid}/id-card", response_model=IdCardState)
async def get_id_card(member: Member, session: Session, request: Request, response: Response) -> IdCardState:
    """Действующая карточка (или null) и история сканирований всех карточек близкого."""
    response.headers.update(NO_STORE)
    card = await active_card(session, member.recipient_id)
    scans = await scan_history(session, member.recipient_id)
    return IdCardState(
        card=_card_out(card, request) if card else None,
        scans=[IdCardScanOut.model_validate(scan, from_attributes=True) for scan in scans],
    )


@router.post(
    "/recipients/{rid}/id-card",
    response_model=IdCardOut,
    status_code=201,
    max_body_size=MAX_JSON_BODY,
    responses={422: {"model": ErrorResponse, "description": "Родной не найден или без телефона"}},
)
async def create_id_card(body: IdCardIn, member: Member, session: Session, request: Request) -> IdCardOut:
    """Выпустить карточку; действующая отзывается — её QR перестаёт работать («Перевыпустить»)."""
    recipient = await lock_recipient(session, member.recipient_id)  # одна действующая карточка
    if recipient is None:
        raise not_found()
    relatives = await phone_relatives(session, recipient.id, body.phone_relative_ids)
    if len(relatives) != len(body.phone_relative_ids):
        raise AppError(422, "RELATIVE_PHONE_REQUIRED", "Choose relatives of this person who have a phone")
    card = await issue_card(
        session,
        recipient.id,
        shown_name=body.shown_name,
        phone_relative_ids=body.phone_relative_ids,
        show_memory_line=body.show_memory_line,
        show_address=body.show_address,
        created_by=member.user_id,
        now=datetime.now(UTC),
    )
    await session.commit()
    return _card_out(card, request)


@router.get(
    "/recipients/{rid}/id-card.pdf",
    response_class=Response,
    responses={
        200: {"content": {"application/pdf": {}}, "description": "Лист A4 для печати"},
        404: {"model": ErrorResponse, "description": "Карточка не выпущена"},
    },
)
async def id_card_pdf(
    member: Member, session: Session, request: Request, lang: Lang | None = None
) -> Response:
    """PDF карточки (ТЗ 8.17.1): тексты на ky и ru.

    `lang` — какой язык первым; по умолчанию — язык близкого.
    """
    card = await active_card(session, member.recipient_id)
    recipient = await session.get(CareRecipient, member.recipient_id)
    if card is None or recipient is None:
        raise not_found()
    relatives = await phone_relatives(session, recipient.id, list(card.phone_relative_ids))
    print_lang: Lang = lang or ("ru" if recipient.locale == "ru" else "ky")
    data = CardPrint(
        url=found_url(request.app.state.settings.PUBLIC_FRONTEND_URL, card.token),
        shown_name=card.shown_name,
        phones=[(relative.name, relative.phone or "") for relative in relatives],
        show_memory_line=card.show_memory_line,
        lang=print_lang,
    )
    await session.commit()
    pdf = await run_in_threadpool(render_id_card, data)
    return Response(
        pdf,
        media_type="application/pdf",
        headers={**NO_STORE, "Content-Disposition": 'attachment; filename="es-id-card.pdf"'},
    )


@router.delete("/id-cards/{card_id}", status_code=204)
async def revoke_id_card(card_id: uuid.UUID, user: CurrentUser, session: Session) -> Response:
    """Отозвать карточку: страница нашедшего по её QR отвечает «Карточка недействительна»."""
    card = await session.scalar(
        select(IdCard)
        .join(CareCircleMember, CareCircleMember.recipient_id == IdCard.recipient_id)
        .where(IdCard.id == card_id, CareCircleMember.user_id == user.id)
        .with_for_update(of=IdCard)
    )
    if card is None:
        raise not_found()
    if card.revoked_at is None:
        card.revoked_at = datetime.now(UTC)
    await session.commit()
    return Response(status_code=204)
