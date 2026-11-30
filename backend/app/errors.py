"""Единый формат ошибок API: `{"detail": "...", "code": "SOME_CODE"}` (ТЗ 10)."""

from __future__ import annotations

from http import HTTPStatus
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from starlette.exceptions import HTTPException as StarletteHTTPException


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


def _status_code_name(status_code: int) -> str:
    try:
        return HTTPStatus(status_code).name
    except ValueError:
        return "ERROR"


def _body(detail: str, code: str, **extra: Any) -> dict[str, Any]:
    return {"detail": detail, "code": code, **extra}


async def _app_error_handler(_: Request, exc: AppError) -> JSONResponse:
    return JSONResponse(_body(exc.detail, exc.code), status_code=exc.status_code, headers=exc.headers)


async def _http_error_handler(_: Request, exc: StarletteHTTPException) -> JSONResponse:
    detail = exc.detail if isinstance(exc.detail, str) else HTTPStatus(exc.status_code).phrase
    return JSONResponse(
        _body(detail, _status_code_name(exc.status_code)),
        status_code=exc.status_code,
        headers=getattr(exc, "headers", None),
    )


async def _validation_error_handler(_: Request, exc: RequestValidationError) -> JSONResponse:
    errors = [
        {"loc": list(e.get("loc", ())), "msg": str(e.get("msg", "")), "type": str(e.get("type", ""))}
        for e in exc.errors()
    ]
    return JSONResponse(_body("Validation error", "VALIDATION_ERROR", errors=errors), status_code=422)


def install_error_handlers(app: FastAPI) -> None:
    app.add_exception_handler(AppError, _app_error_handler)  # type: ignore[arg-type]
    app.add_exception_handler(StarletteHTTPException, _http_error_handler)  # type: ignore[arg-type]
    app.add_exception_handler(RequestValidationError, _validation_error_handler)  # type: ignore[arg-type]
