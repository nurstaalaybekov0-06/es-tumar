"""Служебные эндпоинты (ТЗ 10, `/internal/tick`): вызывает cron-job.org с заголовком `X-Cron-Secret`."""

from __future__ import annotations

import hmac
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Header, Request
from pydantic import BaseModel

from app.errors import AppError, ErrorResponse
from app.services.scheduler import tick

router = APIRouter(prefix="/internal", tags=["internal"])


class TickOut(BaseModel):
    """Краткая статистика тика (ТЗ 10, `/internal/tick`)."""

    locked: bool
    events_created: int
    notified: int
    renotified: int
    missed: int
    skipped: int
    checkin_alerts: int
    daily_jobs: int
    rule_alerts: int
    iqcode_reminders: int
    cleaned: int
    telegram_sent: int
    duration_ms: int


@router.post(
    "/tick",
    response_model=TickOut,
    responses={401: {"model": ErrorResponse, "description": "Нет или неверный X-Cron-Secret"}},
)
async def run_tick(
    request: Request, x_cron_secret: Annotated[str | None, Header(alias="X-Cron-Secret")] = None
) -> TickOut:
    """Тик планировщика (ТЗ 8.7.3). Без настроенного `CRON_SECRET` эндпоинт закрыт."""
    secret: str = request.app.state.settings.CRON_SECRET
    if not secret or not x_cron_secret or not hmac.compare_digest(secret.encode(), x_cron_secret.encode()):
        raise AppError(401, "UNAUTHORIZED", "Invalid cron secret")
    state = request.app.state
    stats = await tick(
        state.engine,
        state.sessionmaker,
        state.telegram,
        datetime.now(UTC),
        frontend_url=state.settings.PUBLIC_FRONTEND_URL,
        storage=state.storage,
    )
    return TickOut(**stats.public())
