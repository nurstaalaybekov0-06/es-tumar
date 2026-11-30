"""Публичные эндпоинты (ТЗ 10.1)."""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

from app import __version__
from app.db import check_database
from app.errors import AppError, ErrorResponse
from app.i18n.findings import Lang
from app.ratelimit import GUEST_CLOCK_SCORE, limiter
from app.schemas.clock import ClockScoreResponse
from app.services.clock.recognizer import DigitRecognizer
from app.services.clock.scorer import score_clock
from app.services.clock.types import ClockInput

router = APIRouter(tags=["public"])


class HealthResponse(BaseModel):
    status: Literal["ok", "degraded"]
    db: Literal["ok", "error"]
    version: str


@router.get("/health", response_model=HealthResponse)
async def health(request: Request) -> HealthResponse:
    # При недоступной БД отвечаем 200 c db="error": иначе Render перезапускал бы сервис по health check.
    db_ok = await check_database(request.app.state.engine)
    return HealthResponse(
        status="ok" if db_ok else "degraded", db="ok" if db_ok else "error", version=__version__
    )


def get_recognizer(request: Request) -> DigitRecognizer | None:
    """Распознаватель цифр, загруженный при старте (None — модели digits.onnx ещё нет)."""
    return getattr(request.app.state, "recognizer", None)


@router.post(
    "/public/clock/score",
    response_model=ClockScoreResponse,
    responses={
        413: {"model": ErrorResponse, "description": "Тело запроса больше 1 МБ"},
        429: {"model": ErrorResponse, "description": "Больше 30 оценок в час с одного IP"},
        503: {"model": ErrorResponse, "description": "Модель распознавания цифр не загружена"},
    },
)
@limiter.limit(GUEST_CLOCK_SCORE)
async def score_guest_clock(
    request: Request,
    body: ClockInput,
    recognizer: Annotated[DigitRecognizer | None, Depends(get_recognizer)],
    lang: Lang = "ru",
    education_years: Annotated[int | None, Query(ge=0, le=30)] = None,
) -> ClockScoreResponse:
    """Гостевая оценка теста часов (ТЗ 7.1, 10.1). Результат на сервере не сохраняется."""
    if recognizer is None:
        raise AppError(503, "RECOGNIZER_UNAVAILABLE", "Digit recognizer is not available")
    return await run_in_threadpool(score_clock, body, recognizer, lang, education_years, None)
