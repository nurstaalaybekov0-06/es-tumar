"""Семья — исключение сессии из нормы и возврат (ТЗ 8.6.2, 10.4)."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from fastapi import APIRouter
from sqlalchemy import select

from app.api.deps import CurrentUser, Session
from app.errors import ErrorResponse, not_found
from app.middleware import MAX_JSON_BODY, BodySizeLimitRoute
from app.models import CareCircleMember, CareRecipient, ClockTest, ElderSession, GameResult
from app.schemas.sessions import SessionOut, SessionPatch
from app.services.sessions import local_day, refresh_index

router = APIRouter(tags=["sessions"], route_class=BodySizeLimitRoute)


@router.patch(
    "/sessions/{session_id}",
    response_model=SessionOut,
    max_body_size=MAX_JSON_BODY,
    responses={413: {"model": ErrorResponse, "description": "Тело запроса больше 1 МБ"}},
)
async def patch_session(
    session_id: uuid.UUID, body: SessionPatch, user: CurrentUser, session: Session
) -> SessionOut:
    recipient = await session.scalar(
        select(CareRecipient)
        .join(ElderSession, ElderSession.recipient_id == CareRecipient.id)
        .join(CareCircleMember, CareCircleMember.recipient_id == CareRecipient.id)
        .where(ElderSession.id == session_id, CareCircleMember.user_id == user.id)
        .with_for_update(of=(CareRecipient, CareCircleMember), key_share=True)
    )
    if recipient is None or (row := await session.get(ElderSession, session_id)) is None:
        raise not_found()
    if body.excluded_from_index:
        row.excluded_from_index = True
        # Автоматические причины (плохое самочувствие, острое состояние) не перезаписываем.
        if row.excluded_reason is None:
            row.excluded_reason = "manual"
    else:
        row.excluded_from_index = False
        row.excluded_reason = None
    # Сессия и её результаты могут относиться к разным местным дням.
    days = {local_day(row.started_at, recipient.timezone)}
    days.update(await session.scalars(select(GameResult.local_day).where(GameResult.session_id == row.id)))
    clocks = await session.scalars(select(ClockTest.created_at).where(ClockTest.session_id == row.id))
    days.update(local_day(created_at, recipient.timezone) for created_at in clocks)
    await refresh_index(session, recipient, days, datetime.now(UTC))
    await session.commit()
    return SessionOut.model_validate(row, from_attributes=True)
