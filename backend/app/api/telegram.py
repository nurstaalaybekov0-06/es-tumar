"""Telegram: привязка из кабинета и вебхук бота (ТЗ 8.8, 10.2)."""

from __future__ import annotations

import hmac
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Header, Request, Response
from pydantic import BaseModel
from sqlalchemy import delete

from app.api.deps import CurrentUser, Session, utcnow
from app.errors import AppError, ErrorResponse
from app.models import TelegramLink, TelegramLinkToken
from app.security import hash_token, new_token
from app.services.telegram_bot import LINK_TOKEN_BYTES, LINK_TOKEN_TTL, process_update

router = APIRouter(tags=["telegram"])

_FAMILY_ERRORS: dict[int | str, dict] = {
    401: {"model": ErrorResponse, "description": "Требуется вход"},
    429: {"model": ErrorResponse, "description": "Лимит запросов превышен"},
    503: {"model": ErrorResponse, "description": "Проверка входа или бот недоступны"},
}


class LinkTokenOut(BaseModel):
    """Ссылка на бота с одноразовым токеном привязки (живёт 15 минут, ТЗ 8.8.2)."""

    deep_link: str
    expires_at: datetime


@router.post("/telegram/link-token", response_model=LinkTokenOut, status_code=201, responses=_FAMILY_ERRORS)
async def create_link_token(
    request: Request, response: Response, user: CurrentUser, session: Session
) -> LinkTokenOut:
    username = request.app.state.settings.TELEGRAM_BOT_USERNAME.strip().lstrip("@")
    if not username:
        raise AppError(503, "TELEGRAM_UNAVAILABLE", "Telegram bot is not configured")
    token = new_token(LINK_TOKEN_BYTES)
    expires_at = utcnow() + LINK_TOKEN_TTL
    # Действует только последняя выданная ссылка.
    await session.execute(
        delete(TelegramLinkToken).where(
            TelegramLinkToken.user_id == user.id, TelegramLinkToken.used_at.is_(None)
        )
    )
    session.add(TelegramLinkToken(token_hash=hash_token(token), user_id=user.id, expires_at=expires_at))
    await session.commit()
    response.headers["Cache-Control"] = "no-store"
    return LinkTokenOut(deep_link=f"https://t.me/{username}?start={token}", expires_at=expires_at)


@router.delete("/telegram/link", status_code=204, responses=_FAMILY_ERRORS)
async def delete_link(user: CurrentUser, session: Session) -> Response:
    await session.execute(delete(TelegramLink).where(TelegramLink.user_id == user.id))
    await session.commit()
    return Response(status_code=204)


@router.post("/telegram/webhook", include_in_schema=False)
async def webhook(
    request: Request,
    secret_header: Annotated[str | None, Header(alias="X-Telegram-Bot-Api-Secret-Token")] = None,
) -> dict[str, bool]:
    """Обновления бота. Без настроенного `TELEGRAM_WEBHOOK_SECRET` эндпоинт закрыт (ТЗ 4.1)."""
    state = request.app.state
    secret: str = state.settings.TELEGRAM_WEBHOOK_SECRET
    if not secret or not secret_header or not hmac.compare_digest(secret.encode(), secret_header.encode()):
        raise AppError(401, "UNAUTHORIZED", "Invalid Telegram secret")
    try:
        update = await request.json()
    except ValueError:
        raise AppError(400, "BAD_REQUEST", "Invalid update") from None
    if isinstance(update, dict):
        # Ошибка обработки не должна давать 5xx: Telegram будет повторять доставку того же обновления.
        await process_update(
            state.sessionmaker,
            state.telegram,
            update,
            now=utcnow(),
            frontend_url=state.settings.PUBLIC_FRONTEND_URL,
        )
    return {"ok": True}
