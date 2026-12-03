"""Точка входа FastAPI."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app import __version__
from app.api import (
    demo,
    dev,
    device,
    device_messages,
    device_reminders,
    device_sessions,
    found,
    internal,
    public,
    telegram,
)
from app.api.deps import UserRateLimiter
from app.api.family import (
    account,
    circle,
    dashboard,
    devices,
    id_cards,
    index,
    location,
    messages,
    observations,
    recipients,
    relatives,
    reminders,
    report,
    sessions,
    signals,
)
from app.config import Settings, get_settings
from app.db import create_engine, create_sessionmaker
from app.errors import (
    ErrorResponse,
    ErrorResponseCORSMiddleware,
    UnhandledErrorMiddleware,
    install_error_handlers,
)
from app.ml.digits import load_recognizer
from app.security import TokenVerifier
from app.services.scheduler import run_periodically
from app.services.storage import create_storage
from app.services.telegram import BotApi, TelegramApiError, create_sender
from app.services.telegram_bot import run_polling

API_PREFIX = "/api"
logger = logging.getLogger(__name__)


def _without_invite_tokens(record: logging.LogRecord) -> bool:
    # Uvicorn пишет URL в access log и ASGI scope в режиме trace.
    return f"{API_PREFIX}/invites/" not in record.getMessage()


async def _start_bot(app: FastAPI, settings: Settings) -> asyncio.Task[None] | None:
    """webhook — `setWebhook` с секретом; polling — фоновый `getUpdates` (ТЗ 8.8.1). Сбой не мешает старту."""
    api = app.state.telegram
    if not isinstance(api, BotApi):
        return None
    if settings.TELEGRAM_MODE == "polling":
        return asyncio.create_task(
            run_polling(api, app.state.sessionmaker, api, frontend_url=settings.PUBLIC_FRONTEND_URL)
        )
    if not settings.TELEGRAM_WEBHOOK_SECRET:
        logger.error("TELEGRAM_WEBHOOK_SECRET_MISSING, webhook not set")
        return None
    url = f"{settings.PUBLIC_BACKEND_URL.rstrip('/')}{API_PREFIX}/telegram/webhook"
    try:
        await api.set_webhook(url, settings.TELEGRAM_WEBHOOK_SECRET)
    except TelegramApiError as exc:
        logger.warning("TELEGRAM_SET_WEBHOOK_FAILED %s", exc)
    return None


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    logging.basicConfig(level=settings.LOG_LEVEL)
    for logger_name in ("uvicorn.access", "uvicorn.asgi"):
        logging.getLogger(logger_name).addFilter(_without_invite_tokens)
    # HTTP-клиент может писать URL и заголовки, а в URL Bot API — токен бота.
    for logger_name in ("httpx", "httpcore"):
        logging.getLogger(logger_name).setLevel(logging.WARNING)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        engine = create_engine(settings)
        app.state.engine = engine
        app.state.sessionmaker = create_sessionmaker(engine)
        try:
            if not hasattr(app.state, "recognizer"):
                try:
                    app.state.recognizer = load_recognizer()
                except Exception:
                    app.state.recognizer = None
                if app.state.recognizer is None:
                    logger.warning("RECOGNIZER_UNAVAILABLE")
            scheduler = None
            if settings.ENABLE_INTERNAL_SCHEDULER:
                # Локально тик раз в минуту в фоне; в проде его вызывает cron-job.org (ТЗ 8.7.3).
                scheduler = asyncio.create_task(
                    run_periodically(
                        engine,
                        app.state.sessionmaker,
                        lambda: app.state.telegram,
                        frontend_url=settings.PUBLIC_FRONTEND_URL,
                        storage=app.state.storage,
                    )
                )
            bot = None
            try:
                bot = await _start_bot(app, settings)
                yield
            finally:
                tasks = [task for task in (scheduler, bot) if task is not None]
                for task in tasks:
                    task.cancel()
                for result in await asyncio.gather(*tasks, return_exceptions=True):
                    if isinstance(result, Exception):
                        logger.error("BACKGROUND_TASK_FAILED %s", type(result).__name__)
        finally:
            try:
                if isinstance(app.state.telegram, BotApi):
                    await app.state.telegram.aclose()
            finally:
                await engine.dispose()

    app = FastAPI(
        title="Эс API",
        version=__version__,
        lifespan=lifespan,
        responses={"default": {"model": ErrorResponse, "description": "Ошибка API"}},
        # gen:api на фронте берёт схему с http://localhost:8000/openapi.json (ТЗ 16, фаза 0)
        openapi_url="/openapi.json",
        docs_url="/docs",
        redoc_url=None,
    )
    app.state.settings = settings
    # Проверка JWT Supabase через JWKS; ключи загружаются лениво при первом запросе семьи.
    app.state.token_verifier = TokenVerifier.for_supabase(settings.SUPABASE_URL, settings.SUPABASE_JWT_SECRET)
    app.state.user_rate_limiter = UserRateLimiter(settings.USER_RATE_LIMIT)
    app.state.telegram = create_sender(settings)
    app.state.reminder_media_slots = asyncio.Semaphore(1)
    app.state.storage = create_storage(
        settings.SUPABASE_URL,
        settings.SUPABASE_SECRET_KEY,
        settings.STORAGE_BUCKET,
        allow_unconfigured=settings.APP_ENV != "prod",
    )

    # Порядок: последний добавленный — внешний. CORS снаружи, чтобы и 413/500 приходили с CORS-заголовками.
    app.add_middleware(UnhandledErrorMiddleware)
    app.add_middleware(
        ErrorResponseCORSMiddleware,
        allow_origins=settings.frontend_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=["Retry-After"],
    )
    install_error_handlers(app)
    app.include_router(public.router, prefix=API_PREFIX)
    app.include_router(account.router, prefix=API_PREFIX)
    app.include_router(recipients.router, prefix=API_PREFIX)
    app.include_router(devices.router, prefix=API_PREFIX)
    app.include_router(circle.router, prefix=API_PREFIX)
    app.include_router(device.pair_router, prefix=API_PREFIX)
    app.include_router(device.router, prefix=API_PREFIX)
    app.include_router(device_sessions.router, prefix=API_PREFIX)
    app.include_router(device_reminders.router, prefix=API_PREFIX)
    app.include_router(device_messages.router, prefix=API_PREFIX)
    app.include_router(sessions.router, prefix=API_PREFIX)
    app.include_router(index.router, prefix=API_PREFIX)
    app.include_router(observations.router, prefix=API_PREFIX)
    app.include_router(signals.router, prefix=API_PREFIX)
    app.include_router(dashboard.router, prefix=API_PREFIX)
    app.include_router(reminders.router, prefix=API_PREFIX)
    app.include_router(messages.router, prefix=API_PREFIX)
    app.include_router(relatives.router, prefix=API_PREFIX)
    app.include_router(location.router, prefix=API_PREFIX)
    app.include_router(id_cards.router, prefix=API_PREFIX)
    app.include_router(report.router, prefix=API_PREFIX)
    app.include_router(found.view_router, prefix=API_PREFIX)
    app.include_router(found.notify_router, prefix=API_PREFIX)
    app.include_router(internal.router, prefix=API_PREFIX)
    app.include_router(telegram.router, prefix=API_PREFIX)
    if settings.DEV_TOOLS:
        app.include_router(dev.router, prefix=API_PREFIX)
    if settings.DEMO_MODE:
        # Без флага `/dev/*` отвечают 404 как несуществующий маршрут и не попадают в схему (ТЗ 10.1).
        app.include_router(demo.router, prefix=API_PREFIX)
    return app


app = create_app()
