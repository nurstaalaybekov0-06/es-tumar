"""Публичные эндпоинты (ТЗ 10.1)."""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool
from starlette.types import Receive, Scope, Send

from app import __version__
from app.db import check_database
from app.errors import AppError, ErrorResponse
from app.i18n.findings import Lang
from app.middleware import MAX_JSON_BODY, BodySizeLimitRoute
from app.ratelimit import guest_clock_rate_limit
from app.schemas.clock import ClockScoreResponse
from app.services.clock.recognizer import DigitRecognizer
from app.services.clock.scorer import score_clock
from app.services.clock.types import ClockInput

router = APIRouter(tags=["public"])


class GuestClockRoute(BodySizeLimitRoute):
    async def handle(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["method"] in self.methods and (response := guest_clock_rate_limit(scope)) is not None:
            await response(scope, receive, send)
            return
        await super().handle(scope, receive, send)


clock_router = APIRouter(route_class=GuestClockRoute)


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


@clock_router.post(
    "/public/clock/score",
    max_body_size=MAX_JSON_BODY,
    response_model=ClockScoreResponse,
    responses={
        413: {"model": ErrorResponse, "description": "Тело запроса больше 1 МБ"},
        429: {
            "model": ErrorResponse,
            "description": "Больше 30 запросов в час с одного IP",
            "headers": {
                "Retry-After": {
                    "description": "Секунды до освобождения квоты",
                    "schema": {"type": "integer", "minimum": 1},
                }
            },
        },
        503: {"model": ErrorResponse, "description": "Модель распознавания цифр не загружена"},
    },
)
async def score_guest_clock(
    body: ClockInput,
    recognizer: Annotated[DigitRecognizer | None, Depends(get_recognizer)],
    lang: Lang = "ru",
    education_years: Annotated[int | None, Query(ge=0, le=30)] = None,
) -> ClockScoreResponse:
    """Гостевая оценка теста часов (ТЗ 7.1, 10.1). Результат на сервере не сохраняется."""
    if recognizer is None:
        raise AppError(503, "RECOGNIZER_UNAVAILABLE", "Digit recognizer is not available")
    return await run_in_threadpool(score_clock, body, recognizer, lang, education_years, None)


router.include_router(clock_router)
