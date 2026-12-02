"""Телефон пожилого: сессии, результаты игр, тест часов (ТЗ 8.4–8.5, 8.22, 10.6)."""

from __future__ import annotations

import uuid
from dataclasses import replace
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Request
from sqlalchemy import select
from starlette.concurrency import run_in_threadpool

from app.api.deps import CurrentDevice, Session
from app.api.public import get_recognizer
from app.errors import AppError, ErrorResponse, not_found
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
from app.services.clock.thumbnail import clock_thumbnail
from app.services.sessions import (
    SCREENING_GAMES,
    decide_session,
    local_day,
    refresh_index,
    screening_complete,
    session_block_code,
)
from app.services.signal_store import refresh_signals
from app.services.telegram import deliver, is_delayed

router = APIRouter(
    prefix="/device",
    tags=["device"],
    route_class=BodySizeLimitRoute,
    responses={413: {"model": ErrorResponse, "description": "Тело запроса больше 1 МБ"}},
)


async def _lock_recipient(session: Session, device: CurrentDevice) -> CareRecipient:
    # Один порядок блокировок для записи результатов, finish и семейного PATCH.
    recipient = await session.get(CareRecipient, device.recipient_id, with_for_update={"key_share": True})
    if recipient is None:
        raise AppError(
            401, "DEVICE_UNAUTHORIZED", "Authentication required", headers={"WWW-Authenticate": "APIKey"}
        )
    return recipient


async def _own_session(session: Session, recipient: CareRecipient, session_id: uuid.UUID) -> ElderSession:
    """Сессия этого подопечного или 404 (чужой id неотличим от несуществующего, ТЗ 10.7)."""
    row = await session.get(ElderSession, session_id)
    if row is None or row.recipient_id != recipient.id:
        raise not_found()
    return row


def _mode_conflict(code: str) -> AppError:
    return AppError(409, code, "This session is not available in the current support mode")


async def _check_result_session(
    session: Session, recipient: CareRecipient, session_id: uuid.UUID | None, *, screening: bool
) -> None:
    row = await _own_session(session, recipient, session_id) if session_id is not None else None
    if row is not None and row.finished_at is not None:
        raise AppError(409, "SESSION_FINISHED", "This session is already finished")
    session_kind = row.kind if row is not None else "daily"
    assisted = row is not None and session_kind == "screening" and row.assisted
    if code := session_block_code(
        "screening" if screening else session_kind, recipient.support_level, assisted
    ):
        raise _mode_conflict(code)


def _check_device_times(recipient: CareRecipient, now: datetime, *moments: datetime | None) -> None:
    if any(moment is not None and not recipient.created_at <= moment <= now for moment in moments):
        raise AppError(422, "VALIDATION_ERROR", "Timestamps must be between recipient creation and now")


@router.post("/sessions", response_model=SessionStarted, status_code=201, max_body_size=MAX_JSON_BODY)
async def start_session(body: SessionStart, device: CurrentDevice, session: Session) -> SessionStarted:
    recipient = await _lock_recipient(session, device)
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
        raise _mode_conflict(decision.code or "CONFLICT")
    _check_device_times(recipient, now, body.client_ts)
    context = body.context.model_dump(exclude_none=True)
    if body.context.feeling == "bad":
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


@router.post(
    "/sessions/{session_id}/finish",
    status_code=204,
    max_body_size=MAX_JSON_BODY,
    responses={409: {"model": ErrorResponse, "description": "Обязательные шаги проверки не сохранены"}},
)
async def finish_session(
    session_id: uuid.UUID, body: SessionFinish, device: CurrentDevice, session: Session
) -> None:
    recipient = await _lock_recipient(session, device)
    row = await _own_session(session, recipient, session_id)
    if row.finished_at is not None:
        return
    steps = {**row.steps, **body.steps}
    if row.kind == "screening" and not await screening_complete(session, row, steps):
        raise AppError(409, "SCREENING_INCOMPLETE", "Required screening steps have not been saved")
    row.steps = steps
    row.finished_at = datetime.now(UTC)
    if row.kind == "screening":
        recipient.test_requested_at = None
    await session.commit()


@router.post("/games", response_model=GameResultOut, status_code=201, max_body_size=MAX_JSON_BODY)
async def save_game(
    body: GameResultIn, device: CurrentDevice, session: Session, request: Request
) -> GameResultOut:
    """Результат игры; в индекс идёт только первая попытка игры за местный день (ТЗ 8.4)."""
    recipient = await _lock_recipient(session, device)
    now = datetime.now(UTC)
    _check_device_times(recipient, now, body.started_at, body.finished_at, body.client_ts)
    day = local_day(body.started_at, recipient.timezone)
    metrics = body.metrics.model_dump()
    if body.client_ts is not None:
        metrics["client_ts"] = body.client_ts.isoformat()
        # Повтор отправки того же результата после потерянного ответа. Другая попытка сохраняется отдельно.
        saved = await session.scalar(
            select(GameResult)
            .where(
                GameResult.recipient_id == recipient.id,
                GameResult.session_id == body.session_id,
                GameResult.game == body.game,
                GameResult.started_at == body.started_at,
                GameResult.finished_at == body.finished_at,
                GameResult.metrics == metrics,
            )
            .order_by(GameResult.created_at, GameResult.id)
            .limit(1)
        )
        if saved is not None:
            return GameResultOut(
                id=saved.id,
                counts_for_index=saved.counts_for_index,
                local_day=saved.local_day.isoformat(),
            )
    await _check_result_session(session, recipient, body.session_id, screening=body.game in SCREENING_GAMES)
    first = await session.scalar(
        select(GameResult).where(
            GameResult.recipient_id == recipient.id,
            GameResult.game == body.game,
            GameResult.local_day == day,
            GameResult.counts_for_index.is_(True),
        )
    )
    # Outbox может доставить более раннюю попытку после уже сохранённой.
    counts = first is None or body.started_at < first.started_at
    if first is not None and counts:
        first.counts_for_index = False
        await session.flush()
    row = GameResult(
        recipient_id=recipient.id,
        session_id=body.session_id,
        game=body.game,
        counts_for_index=counts,
        metrics=metrics,
        started_at=body.started_at,
        finished_at=body.finished_at,
        local_day=day,
    )
    session.add(row)
    await refresh_index(session, recipient, {day}, now)
    messages = await refresh_signals(session, recipient.id, now)  # после каждого результата (ТЗ 8.24.1)
    await session.commit()
    if is_delayed(body.client_ts, now):
        messages = [replace(message, delayed=True) for message in messages]
    await deliver(session, request.app.state.telegram, messages)
    return GameResultOut(id=row.id, counts_for_index=row.counts_for_index, local_day=day.isoformat())


@router.post(
    "/clock-tests",
    response_model=ClockScoreResponse,
    status_code=201,
    max_body_size=MAX_JSON_BODY,
    responses={503: {"model": ErrorResponse, "description": "Модель распознавания цифр не загружена"}},
)
async def save_clock_test(
    body: DeviceClockTestIn,
    device: CurrentDevice,
    session: Session,
    recognizer: Annotated[DigitRecognizer | None, Depends(get_recognizer)],
    request: Request,
) -> ClockScoreResponse:
    """Тест часов в ежемесячной проверке: оценка с учётом образования и сохранение (ТЗ 8.1.8, 10.6)."""
    recipient = await _lock_recipient(session, device)
    await _check_result_session(session, recipient, body.session_id, screening=True)
    if recognizer is None:
        raise AppError(503, "RECOGNIZER_UNAVAILABLE", "Digit recognizer is not available")
    result = await run_in_threadpool(
        score_clock, body, recognizer, recipient.locale, recipient.education_years, recipient.reads_writes
    )
    raw = body.model_dump(exclude={"session_id"}, by_alias=True, mode="json")
    if body.session_id is not None:
        saved = await session.scalar(
            select(ClockTest.id).where(ClockTest.session_id == body.session_id, ClockTest.raw == raw).limit(1)
        )
        if saved is not None:
            return result
    thumbnail = await run_in_threadpool(clock_thumbnail, body)
    now = datetime.now(UTC)
    session.add(
        ClockTest(
            recipient_id=recipient.id,
            session_id=body.session_id,
            raw=raw,
            thumbnail=thumbnail,
            created_at=now,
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
    await refresh_index(session, recipient, set(), now)
    messages = await refresh_signals(session, recipient.id, now)
    await session.commit()
    await deliver(session, request.app.state.telegram, messages)
    return result
