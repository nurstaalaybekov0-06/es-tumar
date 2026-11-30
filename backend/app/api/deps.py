"""Зависимости авторизации (ТЗ 4.1–4.2, 10.7).

Семья — по JWT Supabase, участник или владелец круга заботы, телефон пожилого — по токену устройства.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Annotated

from fastapi import Depends, Header, Request
from limits import parse
from limits.storage import MemoryStorage
from limits.strategies import MovingWindowRateLimiter
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.db import get_session
from app.errors import AppError, not_found
from app.models import CareCircleMember, Device
from app.security import AuthUser, InvalidTokenError, TokenVerifier, hash_token

BEARER = {"WWW-Authenticate": "Bearer"}


def _unauthorized(code: str = "UNAUTHORIZED") -> AppError:
    return AppError(401, code, "Authentication required", headers=BEARER)


class UserRateLimiter:
    """Скользящее окно в памяти процесса (1 воркер Uvicorn)."""

    def __init__(self, limit: str) -> None:
        self._limit = parse(limit)
        self._limiter = MovingWindowRateLimiter(MemoryStorage())

    def hit(self, key: str) -> bool:
        return self._limiter.hit(self._limit, "user", key)

    def reset(self) -> None:
        self._limiter.storage.reset()


def get_verifier(request: Request) -> TokenVerifier:
    return request.app.state.token_verifier


async def get_current_user(
    request: Request,
    verifier: Annotated[TokenVerifier, Depends(get_verifier)],
    authorization: Annotated[str | None, Header()] = None,
) -> AuthUser:
    """Семья: `Authorization: Bearer <JWT Supabase>`; 401 без токена или при неверном токене."""
    if not authorization or not authorization.lower().startswith("bearer "):
        raise _unauthorized()
    token = authorization[7:].strip()
    if not token:
        raise _unauthorized()
    try:
        user = await run_in_threadpool(verifier.verify, token)
    except InvalidTokenError:
        raise _unauthorized("INVALID_TOKEN") from None
    limiter: UserRateLimiter = request.app.state.user_rate_limiter
    if not limiter.hit(str(user.id)):
        raise AppError(429, "RATE_LIMITED", "Too many requests", headers={"Retry-After": "60"})
    return user


CurrentUser = Annotated[AuthUser, Depends(get_current_user)]
Session = Annotated[AsyncSession, Depends(get_session)]


@dataclass(frozen=True)
class Membership:
    recipient_id: uuid.UUID
    user_id: uuid.UUID
    role: str

    @property
    def is_owner(self) -> bool:
        return self.role == "owner"


async def membership_for(session: AsyncSession, recipient_id: uuid.UUID, user_id: uuid.UUID) -> Membership:
    """Членство в круге или 404 — чужие подопечные «не существуют» (ТЗ 4.2)."""
    row = await session.scalar(
        select(CareCircleMember).where(
            CareCircleMember.recipient_id == recipient_id, CareCircleMember.user_id == user_id
        )
    )
    if row is None:
        raise not_found()
    return Membership(recipient_id=row.recipient_id, user_id=row.user_id, role=row.role)


async def require_member(rid: uuid.UUID, user: CurrentUser, session: Session) -> Membership:
    return await membership_for(session, rid, user.id)


async def require_owner(rid: uuid.UUID, user: CurrentUser, session: Session) -> Membership:
    """Только владелец круга: посторонний — 404, участник — 403."""
    membership = await membership_for(session, rid, user.id)
    if not membership.is_owner:
        raise AppError(403, "OWNER_ONLY", "Only the circle owner can do this")
    return membership


Member = Annotated[Membership, Depends(require_member)]
Owner = Annotated[Membership, Depends(require_owner)]


@dataclass(frozen=True)
class DeviceContext:
    device_id: uuid.UUID
    recipient_id: uuid.UUID


async def get_device(
    session: Session,
    x_device_token: Annotated[str | None, Header()] = None,
) -> DeviceContext:
    """Телефон пожилого: `X-Device-Token`; в БД — только SHA-256; неизвестный / отозванный → 401 (ТЗ 4.1)."""
    if not x_device_token:
        raise _unauthorized("DEVICE_UNAUTHORIZED")
    device = await session.scalar(select(Device).where(Device.token_hash == hash_token(x_device_token)))
    if device is None or device.revoked_at is not None:
        raise _unauthorized("DEVICE_UNAUTHORIZED")
    return DeviceContext(device_id=device.id, recipient_id=device.recipient_id)


CurrentDevice = Annotated[DeviceContext, Depends(get_device)]


def utcnow() -> datetime:
    return datetime.now(UTC)
