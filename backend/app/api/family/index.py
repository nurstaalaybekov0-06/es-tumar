"""Семья — индекс «Эс»: пересборка личной нормы (ТЗ 8.6.3, 10.3)."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Response

from app.api.deps import Owner, Session
from app.errors import not_found
from app.models import CareRecipient
from app.services.index.store import recompute_day, reset_baseline, today_for

router = APIRouter(prefix="/recipients/{rid}", tags=["index"])


@router.post("/baseline/reset", status_code=204, response_class=Response)
async def baseline_reset(rid: uuid.UUID, owner: Owner, session: Session) -> Response:
    """Пересобрать норму (например, после болезни): в неё идут только результаты после сброса.

    Только владелец круга.
    """
    recipient = await session.get(CareRecipient, rid)
    if recipient is None:
        raise not_found()
    now = datetime.now(UTC)
    await reset_baseline(session, recipient, now)
    await session.commit()
    await recompute_day(session, rid, today_for(recipient, now))
    await session.commit()
    return Response(status_code=204)
