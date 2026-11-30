"""Телефон пожилого: сессии, результаты игр, тест часов (ТЗ 8.4–8.5, 8.22, 10.6)."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy import exists, select
from starlette.concurrency import run_in_threadpool

from app.api.deps import CurrentDevice, Session
from app.api.public import get_recognizer
from app.errors import AppError, not_found
from app.middleware import MAX_JSON_BODY, BodySizeLimitRoute
from app.models import CareRecipient, ClockTest, ElderSession, GameResult
from app.schemas.clock import ClockScoreResponse
from app.schemas.sessions import (
    DeviceClockTestIn,
    GameResultIn,
    GameResultOut,
    SessionFinish,
    SessionStart,
    SessionStarted,
)
from app.services.clock.recognizer import DigitRecognizer
from app.services.clock.scorer import score_clock
from app.services.clock.types import ClockInput
from app.services.index.store import recompute_day, today_for
from app.services.sessions import decide_session, local_day

router = APIRouter(prefix="/device", tags=["device"], route_class=BodySizeLimitRoute)


async def _recipient(session: Session, device: CurrentDevice) -> CareRecipient:
    recipient = await session.get(CareRecipient, device.recipient_id)
    if recipient is None:
        raise AppError(
            401, "DEVICE_UNAUTHORIZED", "Authentication required", headers={"WWW-Authenticate": "Bearer"}
        )
    return recipient


async def _own_session(
    session: Session, device: CurrentDevice, session_id: uuid.UUID | None
) -> ElderSession | None:
    """Сессия этого подопечного или 404 (чужой id неотличим от несуществующего, ТЗ 10.7)."""
    if session_id is None:
        return None
    row = await session.get(ElderSession, session_id)
    if row is None or row.recipient_id != device.recipient_id:
        raise not_found()
    return row


async def _refresh_index(session: Session, recipient: CareRecipient, days: set) -> None:
    """После каждого нового результата — снимок индекса за сегодня (и за день результата, если он раньше)."""
    for day in {today_for(recipient, datetime.now(UTC)), *days}:
        await recompute_day(session, recipient.id, day)
    await session.commit()


@router.post("/sessions", response_model=SessionStarted, status_code=201)
async def start_session(body: SessionStart, device: CurrentDevice, session: Session) -> SessionStarted:
    recipient = await _recipient(session, device)
    now = datetime.now(UTC)
    decision = decide_session(
        kind=body.kind,
        support_level=recipient.support_level,
        assisted=body.assisted,
        feeling=body.context.feeling,
        acute_window_until=recipient.acute_window_until,
        today=local_day(now, recipient.timezone),
    )
    if not decision.allowed:
        raise AppError(
            409, decision.code or "CONFLICT", "This session is not available in the current support mode"
        )
    context = body.context.model_dump(exclude_none=True)
    if decision.reason == "unwell":
        context["unwell"] = True
    if body.client_ts is not None:
        context["client_ts"] = body.client_ts.isoformat()
    row = ElderSession(
        recipient_id=recipient.id,
        device_id=device.device_id,
        kind=body.kind,
        started_at=now,
        context=context,
        assisted=body.assisted,
        support_level=recipient.support_level,
        excluded_from_index=decision.excluded,
        excluded_reason=decision.reason,
    )
    session.add(row)
    await session.commit()
    return SessionStarted(
        session_id=row.id,
        excluded_from_index=row.excluded_from_index,
        excluded_reason=row.excluded_reason,  # type: ignore[arg-type]
    )


@router.post("/sessions/{session_id}/finish", status_code=204)
async def finish_session(
    session_id: uuid.UUID, body: SessionFinish, device: CurrentDevice, session: Session
) -> None:
    row = await _own_session(session, device, session_id)
    assert row is not None  # noqa: S101 — _own_session с id всегда возвращает строку или бросает 404
    row.steps = {**row.steps, **body.steps}
    if row.finished_at is None:
        row.finished_at = datetime.now(UTC)
    await session.commit()


@router.post("/games", response_model=GameResultOut, status_code=201)
async def save_game(body: GameResultIn, device: CurrentDevice, session: Session) -> GameResultOut:
    """Результат игры; в индекс идёт только первая попытка игры за местный день (ТЗ 8.4)."""
    recipient = await _recipient(session, device)
    await _own_session(session, device, body.session_id)
    day = local_day(body.started_at, recipient.timezone)
    already = await session.scalar(
        select(
            exists().where(
                GameResult.recipient_id == recipient.id,
                GameResult.game == body.game,
                GameResult.local_day == day,
                GameResult.counts_for_index.is_(True),
            )
        )
    )
    row = GameResult(
        recipient_id=recipient.id,
        session_id=body.session_id,
        game=body.game,
        counts_for_index=not already,
        metrics={**body.metrics, **({"client_ts": body.client_ts.isoformat()} if body.client_ts else {})},
        started_at=body.started_at,
        finished_at=body.finished_at,
        local_day=day,
    )
    session.add(row)
    await session.commit()
    await _refresh_index(session, recipient, {day})
    return GameResultOut(id=row.id, counts_for_index=row.counts_for_index, local_day=day.isoformat())


@router.post("/clock-tests", response_model=ClockScoreResponse, status_code=201, max_body_size=MAX_JSON_BODY)
async def save_clock_test(
    body: DeviceClockTestIn,
    device: CurrentDevice,
    session: Session,
    recognizer: Annotated[DigitRecognizer | None, Depends(get_recognizer)],
) -> ClockScoreResponse:
    """Тест часов в ежемесячной проверке: оценка с учётом образования и сохранение (ТЗ 8.1.8, 10.6)."""
    if recognizer is None:
        raise AppError(503, "RECOGNIZER_UNAVAILABLE", "Digit recognizer is not available")
    recipient = await _recipient(session, device)
    await _own_session(session, device, body.session_id)
    drawing = ClockInput.model_validate(body.model_dump(exclude={"session_id"}, by_alias=True))
    result = await run_in_threadpool(
        score_clock, drawing, recognizer, recipient.locale, recipient.education_years, recipient.reads_writes
    )
    session.add(
        ClockTest(
            recipient_id=recipient.id,
            session_id=body.session_id,
            raw=drawing.model_dump(by_alias=True, mode="json"),
            total=result.total,
            contour=result.contour.score,
            numbers=result.numbers.score,
            hands=result.hands.score,
            level=result.level,
            findings=[f.model_dump(mode="json") for f in result.findings],
            process=result.process.model_dump(mode="json"),
            detected=result.detected.model_dump(mode="json"),
            model_version=result.model_version,
        )
    )
    await session.commit()
    await _refresh_index(session, recipient, set())
    return result
