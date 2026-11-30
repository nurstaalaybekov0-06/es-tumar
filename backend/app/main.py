"""Точка входа FastAPI."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app import __version__
from app.api import public
from app.config import Settings, get_settings
from app.db import create_engine, create_sessionmaker
from app.errors import (
    ErrorResponse,
    ErrorResponseCORSMiddleware,
    UnhandledErrorMiddleware,
    install_error_handlers,
)

API_PREFIX = "/api"


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    logging.basicConfig(level=settings.LOG_LEVEL)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        engine = create_engine(settings)
        app.state.engine = engine
        app.state.sessionmaker = create_sessionmaker(engine)
        try:
            yield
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

    app.add_middleware(UnhandledErrorMiddleware)
    app.add_middleware(
        ErrorResponseCORSMiddleware,
        allow_origins=settings.frontend_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    install_error_handlers(app)
    app.include_router(public.router, prefix=API_PREFIX)
    return app


app = create_app()
