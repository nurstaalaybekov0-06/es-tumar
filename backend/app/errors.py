"""Единый формат ошибок API: `{"detail": "...", "code": "SOME_CODE"}` (ТЗ 10)."""

from __future__ import annotations

import logging
from http import HTTPStatus

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from starlette.datastructures import Headers
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.middleware.cors import CORSMiddleware
from starlette.responses import Response

logger = logging.getLogger(__name__)


class ErrorResponse(BaseModel):
    detail: str
    code: str


class AppError(Exception):
    """Ошибка бизнес-логики с машинным кодом."""

    def __init__(
        self,
        status_code: int,
        code: str,
        detail: str | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        self.status_code = status_code
        self.code = code
        self.detail = detail or HTTPStatus(status_code).phrase
        self.headers = headers
        super().__init__(self.detail)


def not_found(detail: str = "Not found") -> AppError:
    # Чужие ресурсы — всегда 404, а не 403, чтобы не раскрывать их существование (ТЗ 4.2).
    return AppError(404, "NOT_FOUND", detail)


def error_response(
    status_code: int, code: str, detail: str, headers: dict[str, str] | None = None
) -> JSONResponse:
    return JSONResponse({"detail": detail, "code": code}, status_code=status_code, headers=headers)


def payload_too_large() -> JSONResponse:
    return error_response(413, "PAYLOAD_TOO_LARGE", "Request body too large")


async def _app_error_handler(_: Request, exc: AppError) -> JSONResponse:
    return error_response(exc.status_code, exc.code, exc.detail, exc.headers)


async def _http_error_handler(_: Request, exc: StarletteHTTPException) -> JSONResponse:
    if exc.status_code == 413:
        return payload_too_large()
    try:
        status = HTTPStatus(exc.status_code)
    except ValueError:
        code, phrase = "ERROR", "HTTP error"
    else:
        code, phrase = status.name, status.phrase
    detail = exc.detail if isinstance(exc.detail, str) else phrase
    return error_response(exc.status_code, code, detail, exc.headers)


async def _validation_error_handler(_: Request, __: RequestValidationError) -> JSONResponse:
    return error_response(422, "VALIDATION_ERROR", "Validation error")


class UnhandledErrorMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        try:
            return await call_next(request)
        except Exception:
            # Текст исключения может содержать данные запроса или параметры БД (ТЗ 12).
            logger.error("INTERNAL_SERVER_ERROR")
            return error_response(500, "INTERNAL_SERVER_ERROR", "Internal Server Error")


class ErrorResponseCORSMiddleware(CORSMiddleware):
    def preflight_response(self, request_headers: Headers) -> Response:
        response = super().preflight_response(request_headers)
        if response.status_code < 400:
            return response
        headers = {key: value for key, value in response.headers.items() if not key.startswith("content-")}
        return error_response(response.status_code, "CORS_REJECTED", "Disallowed CORS request", headers)


def install_error_handlers(app: FastAPI) -> None:
    app.add_exception_handler(AppError, _app_error_handler)  # type: ignore[arg-type]
    app.add_exception_handler(StarletteHTTPException, _http_error_handler)  # type: ignore[arg-type]
    app.add_exception_handler(RequestValidationError, _validation_error_handler)  # type: ignore[arg-type]
