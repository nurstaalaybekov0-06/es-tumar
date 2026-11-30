"""Ранний отказ по Content-Length для маршрутов с лимитом тела FastAPI."""

from __future__ import annotations

from fastapi.routing import APIRoute
from starlette.datastructures import Headers
from starlette.types import Receive, Scope, Send

from app.errors import payload_too_large

MAX_JSON_BODY = 1024 * 1024


class BodySizeLimitRoute(APIRoute):
    async def handle(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["method"] in self.methods and self.max_body_size is not None:
            # Штатный лимит FastAPI считает байты при чтении. Здесь отвечаем JSON до чтения
            # при заведомо большом Content-Length, иначе Starlette отправит свой текстовый 413.
            for value in Headers(scope=scope).getlist("content-length"):
                try:
                    declared = int(value)
                except ValueError:
                    continue
                if declared > self.max_body_size:
                    await payload_too_large()(scope, receive, send)
                    return
        await super().handle(scope, receive, send)
