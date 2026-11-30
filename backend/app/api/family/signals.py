"""Семья — сигналы и острое состояние (ТЗ 8.24, 10.3)."""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime

from fastapi import APIRouter, Request

from app.api.deps import Member, Session
from app.errors import not_found
from app.i18n import signals as texts
from app.i18n.findings import Lang
from app.models import CareRecipient
from app.schemas.signals import SignalReasonOut, SignalSourceOut, SignalsOut
from app.services import signal_store
from app.services.acute import active_window_until, resolve_acute
from app.services.sessions import local_day
from app.services.signals import SOURCES, stored_level_at
from app.services.telegram import deliver

router = APIRouter(prefix="/recipients/{rid}", tags=["signals"])


def signals_view(
    recipient: CareRecipient, stored: dict, lang: Lang, now: datetime | None = None
) -> SignalsOut:
    now = now if now is not None else datetime.now(UTC)
    level = stored_level_at(stored, now)
    title, text = texts.LEVELS[lang][level]
    sources = []
    for key in SOURCES:
        raw = (stored.get("sources") or {}).get(key) or {"status": "ok", "reasons": []}
        reasons = [
            SignalReasonOut(
                code=r["code"],
                date=date.fromisoformat(r["date"]),
                strong=bool(r.get("strong")),
                text=texts.reason_text(lang, r),
            )
            for r in raw.get("reasons", [])
        ]
        sources.append(
            SignalSourceOut(key=key, status=raw["status"], title=texts.SOURCES[lang][key], reasons=reasons)
        )
    computed = stored.get("computed_at")
    acute = stored.get("acute_since")
    return SignalsOut(
        level=level,
        title=title,
        text=text,
        computed_at=datetime.fromisoformat(computed) if computed else None,
        sources=sources,
        acute_since=datetime.fromisoformat(acute) if level == "urgent" and acute else None,
        acute_window_until=active_window_until(
            recipient.acute_window_until, local_day(now, recipient.timezone)
        ),
    )


@router.get("/signals", response_model=SignalsOut)
async def get_signals(rid: uuid.UUID, member: Member, session: Session, lang: Lang = "ru") -> SignalsOut:
    """Сохранённый расчёт; если его ещё не было — считаем без сохранения и без сообщений."""
    recipient = await session.get(CareRecipient, rid)
    if recipient is None:
        raise not_found()
    stored = recipient.signals or {}
    if not stored.get("level"):
        now = datetime.now(UTC)
        stored = (await signal_store.compute(session, recipient, now)).to_json(now)
    return signals_view(recipient, stored, lang)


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
