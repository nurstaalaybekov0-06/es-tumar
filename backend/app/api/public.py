"""Публичные эндпоинты (ТЗ 10.1)."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel

from app import __version__
from app.db import check_database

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
