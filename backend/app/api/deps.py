"""Зависимости авторизации (ТЗ 4.1–4.2, 10.7).

Семья — по JWT Supabase, участник или владелец круга заботы, телефон пожилого — по токену устройства.
"""

from __future__ import annotations

import uuid
from collections import Counter, deque
from dataclasses import dataclass
from datetime import UTC, datetime
from time import monotonic
from typing import Annotated

from fastapi import Depends, Request
from fastapi.security import APIKeyHeader, HTTPAuthorizationCredentials, HTTPBearer
from limits import parse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.db import get_session
from app.errors import AppError, not_found
from app.models import CareCircleMember, Device
from app.security import AuthUser, InvalidTokenError, JwksUnavailableError, TokenVerifier, hash_token

bearer_auth = HTTPBearer(auto_error=False)
device_auth = APIKeyHeader(name="X-Device-Token", auto_error=False)


def _unauthorized(code: str = "UNAUTHORIZED", scheme: str = "Bearer") -> AppError:
    return AppError(401, code, "Authentication required", headers={"WWW-Authenticate": scheme})


class UserRateLimiter:
    """Скользящее окно в памяти процесса (1 воркер Uvicorn)."""

    def __init__(self, limit: str) -> None:
        self._limit = parse(limit)
        self.window_seconds = self._limit.get_expiry()
        self._requests: deque[tuple[float, str]] = deque()
        self._counts: Counter[str] = Counter()

    def hit(self, key: str) -> bool:
        # Вызывается в event loop без await. Очередь хранит только допущенные
        # запросы текущего окна, включая ключи пользователей, которые больше не заходят.
        now = monotonic()
        cutoff = now - self.window_seconds
        while self._requests and self._requests[0][0] <= cutoff:
            _, expired_key = self._requests.popleft()
            self._counts[expired_key] -= 1
            if self._counts[expired_key] == 0:
                del self._counts[expired_key]
        if self._counts[key] >= self._limit.amount:
            return False
        self._requests.append((now, key))
        self._counts[key] += 1
        return True

    def reset(self) -> None:
        self._requests.clear()
        self._counts.clear()


async def get_verifier(request: Request) -> TokenVerifier:
    return request.app.state.token_verifier


async def get_current_user(
    request: Request,
    verifier: Annotated[TokenVerifier, Depends(get_verifier)],
    authorization: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_auth)],
) -> AuthUser:
    """Семья: `Authorization: Bearer <JWT Supabase>`; 401 без токена или при неверном токене."""
    if authorization is None:
        raise _unauthorized()
    token = authorization.credentials.strip()
    if not token:
        raise _unauthorized()
    try:
        user = await run_in_threadpool(verifier.verify, token)
    except InvalidTokenError:
        raise _unauthorized("INVALID_TOKEN") from None
    except JwksUnavailableError:
        raise AppError(503, "AUTH_UNAVAILABLE", "Authentication temporarily unavailable") from None
    limiter: UserRateLimiter = request.app.state.user_rate_limiter
    if not limiter.hit(str(user.id)):
        raise AppError(
            429, "RATE_LIMITED", "Too many requests", headers={"Retry-After": str(limiter.window_seconds)}
        )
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


async def require_owner(membership: Annotated[Membership, Depends(require_member)]) -> Membership:
    """Только владелец круга: посторонний — 404, участник — 403."""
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
    x_device_token: Annotated[str | None, Depends(device_auth)] = None,
) -> DeviceContext:
    """Телефон пожилого: `X-Device-Token`; в БД — только SHA-256; неизвестный / отозванный → 401 (ТЗ 4.1)."""
    if not x_device_token:
        raise _unauthorized("DEVICE_UNAUTHORIZED", scheme="APIKey")
    device = await session.scalar(
        select(Device).where(Device.token_hash == hash_token(x_device_token), Device.revoked_at.is_(None))
    )
    if device is None:
        raise _unauthorized("DEVICE_UNAUTHORIZED", scheme="APIKey")
    return DeviceContext(device_id=device.id, recipient_id=device.recipient_id)


CurrentDevice = Annotated[DeviceContext, Depends(get_device)]


def utcnow() -> datetime:
    return datetime.now(UTC)
