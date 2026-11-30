"""Семья — исключение сессии из нормы и возврат (ТЗ 8.6.2, 10.4)."""

from __future__ import annotations

import uuid

from fastapi import APIRouter

from app.api.deps import CurrentUser, Session, membership_for
from app.errors import not_found
from app.models import ElderSession
from app.schemas.sessions import SessionOut, SessionPatch

router = APIRouter(tags=["sessions"])


@router.patch("/sessions/{session_id}", response_model=SessionOut)
async def patch_session(
    session_id: uuid.UUID, body: SessionPatch, user: CurrentUser, session: Session
) -> SessionOut:
    row = await session.get(ElderSession, session_id)
    if row is None:
        raise not_found()
    await membership_for(session, row.recipient_id, user.id)
    if body.excluded_from_index:
        row.excluded_from_index = True
        # Автоматические причины (плохое самочувствие, острое состояние) не перезаписываем.
        if row.excluded_reason is None:
            row.excluded_reason = "manual"
    else:
        row.excluded_from_index = False
        row.excluded_reason = None
    await session.commit()
    return SessionOut(
        id=row.id,
        kind=row.kind,
        started_at=row.started_at,
        finished_at=row.finished_at,
        assisted=row.assisted,
        support_level=row.support_level,
        context=row.context,
        excluded_from_index=row.excluded_from_index,
        excluded_reason=row.excluded_reason,
    )
