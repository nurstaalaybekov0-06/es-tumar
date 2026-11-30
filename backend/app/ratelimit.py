"""Ограничение частоты запросов (slowapi, ТЗ 12). Хранилище — в памяти процесса (1 воркер Uvicorn)."""

from __future__ import annotations

from fastapi import Request
from fastapi.responses import JSONResponse
from slowapi import Limiter
from slowapi.errors import RateLimitExceeded
from slowapi.util import get_remote_address

# Лимиты из ТЗ 12 — в одном месте.
GUEST_CLOCK_SCORE = "30/hour"

limiter = Limiter(key_func=get_remote_address, headers_enabled=False)


async def rate_limit_handler(_: Request, exc: Exception) -> JSONResponse:
    retry_after = "60"
    if isinstance(exc, RateLimitExceeded) and exc.limit is not None:
        retry_after = str(exc.limit.limit.get_expiry())
    return JSONResponse(
        {"detail": "Too many requests", "code": "RATE_LIMITED"},
        status_code=429,
        headers={"Retry-After": retry_after},
    )
