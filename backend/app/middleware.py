"""ASGI-ограничение размера тела запроса (ТЗ 8.1.3: тело оценки часов ≤ 1 МБ; ТЗ 10.7: размеры файлов)."""

from __future__ import annotations

import json
import re
from collections.abc import Iterable

from starlette.types import ASGIApp, Message, Receive, Scope, Send

DEFAULT_MAX_BODY = 1024 * 1024  # 1 МБ — JSON-запросы, включая рисунок часов


class BodySizeLimitMiddleware:
    """413 до разбора тела: по заголовку Content-Length и по фактически прочитанным байтам (chunked)."""

    def __init__(
        self,
        app: ASGIApp,
        default_limit: int = DEFAULT_MAX_BODY,
        path_limits: Iterable[tuple[str, int]] = (),
    ) -> None:
        self.app = app
        self.default_limit = default_limit
        self.path_limits = [(re.compile(pattern), limit) for pattern, limit in path_limits]

    def limit_for(self, path: str) -> int:
        for pattern, limit in self.path_limits:
            if pattern.fullmatch(path):
                return limit
        return self.default_limit

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        limit = self.limit_for(scope["path"])
        for name, value in scope.get("headers", []):
            if name == b"content-length":
                try:
                    declared = int(value)
                except ValueError:
                    declared = 0
                if declared > limit:
                    await self._reject(send)
                    return

        received = 0
        started = False
        rejected = False

        async def limited_receive() -> Message:
            # FastAPI превращает любое исключение при чтении тела в 400, поэтому не бросаем, а отвечаем 413
            # сами и сообщаем приложению об обрыве соединения; его дальнейший ответ отбрасывается.
            nonlocal received, rejected
            if rejected:
                return {"type": "http.disconnect"}
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    rejected = True
                    if not started:
                        await self._reject(send)
                    return {"type": "http.disconnect"}
            return message

        async def guarded_send(message: Message) -> None:
            nonlocal started
            if rejected:
                return
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, limited_receive, guarded_send)
        except Exception:
            if not rejected:
                raise

    @staticmethod
    async def _reject(send: Send) -> None:
        body = json.dumps({"detail": "Request body too large", "code": "PAYLOAD_TOO_LARGE"}).encode()
        await send(
            {
                "type": "http.response.start",
                "status": 413,
                "headers": [
                    (b"content-type", b"application/json"),
                    (b"content-length", str(len(body)).encode()),
                ],
            }
        )
        await send({"type": "http.response.body", "body": body})
