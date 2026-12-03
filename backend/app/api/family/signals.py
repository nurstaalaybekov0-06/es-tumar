"""Семья — сигналы и острое состояние (ТЗ 8.24, 10.3)."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Request

from app.api.deps import Member, Session
from app.errors import not_found
from app.i18n.findings import Lang
from app.models import CareRecipient
from app.schemas.signals import SignalsOut
from app.services import signal_store
from app.services.acute import resolve_acute
from app.services.signal_view import signals_view
from app.services.telegram import deliver

router = APIRouter(prefix="/recipients/{rid}", tags=["signals"])


@router.get("/signals", response_model=SignalsOut)
async def get_signals(rid: uuid.UUID, member: Member, session: Session, lang: Lang = "ru") -> SignalsOut:
    """Сохранённый расчёт; если его ещё не было — считаем без сохранения и без сообщений."""
    recipient = await session.get(CareRecipient, rid)
    if recipient is None:
        raise not_found()
    stored = recipient.signals or {}
    now = datetime.now(UTC)
    if not stored.get("level"):
        stored = (await signal_store.compute(session, recipient, now)).to_json(now)
    return signals_view(recipient, stored, lang, now)


@router.post("/acute/resolve", response_model=SignalsOut)
async def acute_resolve(
    rid: uuid.UUID, member: Member, request: Request, session: Session, lang: Lang = "ru"
) -> SignalsOut:
    """«Состояние вернулось к обычному» — досрочно закрыть окно острого состояния (любой участник круга)."""
    recipient = await session.get(CareRecipient, rid, with_for_update={"key_share": True})
    if recipient is None:
        raise not_found()
    now = datetime.now(UTC)
    await resolve_acute(session, recipient, now)
    messages = await signal_store.refresh_signals(session, rid, now)
    view = signals_view(recipient, recipient.signals, lang, now)
    await session.commit()
    await deliver(session, request.app.state.telegram, messages)
    return view
