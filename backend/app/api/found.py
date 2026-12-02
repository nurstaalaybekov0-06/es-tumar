"""Страница нашедшего: публично, без входа (ТЗ 8.17.2, 10.1, 12; задача 5.4).

Лимиты IP проверяются до разбора тела и до поиска токена (перебор токенов тоже упирается в лимит).
Отозванный или несуществующий токен — 404. Нет фамилии, медицинских данных, фото; адрес — по флагу семьи.
"""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter, Request, Response
from starlette.types import Receive, Scope, Send

from app.api.deps import Session
from app.errors import AppError, ErrorResponse, not_found
from app.middleware import MAX_JSON_BODY, BodySizeLimitRoute
from app.models import CareRecipient
from app.ratelimit import found_notify_rate_limit, found_view_rate_limit
from app.schemas.id_cards import FoundNotifyIn, FoundNotifyOut, FoundOut, FoundPhone
from app.services.idcard import (
    FOUND_NOTIFY_CARD_PER_DAY,
    FinderReport,
    card_by_token,
    log_view,
    notify_quota_left,
    phone_relatives,
    raise_lost_found,
)
from app.services.location import lock_recipient
from app.services.telegram import deliver

PRIVATE = {"Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow"}
RETRY_AFTER = {
    "Retry-After": {
        "description": "Секунды до освобождения квоты",
        "schema": {"type": "integer", "minimum": 1},
    }
}


class FoundViewRoute(BodySizeLimitRoute):
    async def handle(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["method"] in self.methods and (response := found_view_rate_limit(scope)) is not None:
            await response(scope, receive, send)
            return
        await super().handle(scope, receive, send)


class FoundNotifyRoute(BodySizeLimitRoute):
    async def handle(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["method"] in self.methods and (response := found_notify_rate_limit(scope)) is not None:
            await response(scope, receive, send)
            return
        await super().handle(scope, receive, send)


view_router = APIRouter(tags=["found"], route_class=FoundViewRoute)
notify_router = APIRouter(tags=["found"], route_class=FoundNotifyRoute)


@view_router.get(
    "/public/found/{token}",
    response_model=FoundOut,
    responses={
        404: {"model": ErrorResponse, "description": "Карточка недействительна"},
        429: {
            "model": ErrorResponse,
            "description": "Больше 60 запросов в час с одного IP",
            "headers": RETRY_AFTER,
        },
    },
)
async def found_page(token: str, session: Session, response: Response) -> FoundOut:
    """Данные страницы нашедшего. Открытие записывается в историю, Telegram не отправляется."""
    response.headers.update(PRIVATE)
    card = await card_by_token(session, token, lock=True)
    if card is None:
        raise not_found()
    recipient = await session.get(CareRecipient, card.recipient_id)
    if recipient is None:
        raise not_found()
    relatives = await phone_relatives(session, recipient.id, list(card.phone_relative_ids))
    log_view(session, card, datetime.now(UTC))
    result = FoundOut(
        shown_name=card.shown_name,
        grammatical_gender=recipient.grammatical_gender
        if recipient.grammatical_gender in ("f", "m")
        else None,
        phones=[
            FoundPhone(name=relative.name, relation=relative.relation, phone=relative.phone or "")  # type: ignore[arg-type]
            for relative in relatives
        ],
        show_memory_line=card.show_memory_line,
        address=(recipient.home_address or None) if card.show_address else None,
    )
    await session.commit()
    return result


@notify_router.post(
    "/public/found/{token}/notify",
    response_model=FoundNotifyOut,
    status_code=201,
    max_body_size=MAX_JSON_BODY,
    responses={
        404: {"model": ErrorResponse, "description": "Карточка недействительна"},
        429: {
            "model": ErrorResponse,
            "description": "Больше 5 запросов в час с одного IP или 20 в сутки на карточку",
            "headers": RETRY_AFTER,
        },
    },
)
async def found_notify(
    token: str, body: FoundNotifyIn, session: Session, request: Request, response: Response
) -> FoundNotifyOut:
    """«Сообщить родным»: тревога `lost_found` (critical) и Telegram кругу; без координат тоже."""
    response.headers.update(PRIVATE)
    found = await card_by_token(session, token)
    if found is None:
        raise not_found()
    # Порядок блокировок как у остальных тревог: сначала близкий, потом карточка.
    recipient = await lock_recipient(session, found.recipient_id)
    card = await card_by_token(session, token, lock=True)
    if recipient is None or card is None:
        raise not_found()
    now = datetime.now(UTC)
    if not await notify_quota_left(session, card, now):
        raise AppError(
            429,
            "RATE_LIMITED",
            f"No more than {FOUND_NOTIFY_CARD_PER_DAY} reports per card a day",
            headers={"Retry-After": "3600"},
        )
    report = FinderReport(
        lat=body.lat,
        lng=body.lng,
        accuracy_m=body.accuracy,
        finder_phone=body.finder_phone,
        message=body.message,
    )
    _, messages = await raise_lost_found(session, recipient, card, report, now)
    await session.commit()
    await deliver(session, request.app.state.telegram, messages)
    return FoundNotifyOut()
