"""Проверка JWT Supabase (ТЗ 4.1, 14.2) и хеширование токенов (ТЗ 4.1, 12).

Новые проекты Supabase подписывают токены асимметричным ключом (ES256) — проверяем через JWKS
`{SUPABASE_URL}/auth/v1/.well-known/jwks.json` (PyJWKClient с кешем). Если задан `SUPABASE_JWT_SECRET`,
поддерживаем и старые токены HS256. Требуем `aud="authenticated"`, `iss={SUPABASE_URL}/auth/v1`
и срок действия.
"""

from __future__ import annotations

import hashlib
import secrets
import uuid
from dataclasses import dataclass, field
from time import monotonic
from typing import Any, Protocol

import jwt
from cryptography.hazmat.primitives.asymmetric import ec
from jwt import PyJWK, PyJWKClient

AUDIENCE = "authenticated"
ASYMMETRIC_ALGORITHMS = ["ES256", "RS256"]
JWKS_CACHE_SECONDS = 600
JWKS_RETRY_SECONDS = 5


class InvalidTokenError(Exception):
    """Токен отсутствует, подделан, просрочен или выписан не тем проектом."""


class JwksUnavailableError(Exception):
    """Источник ключей временно недоступен."""


@dataclass(frozen=True)
class AuthUser:
    id: uuid.UUID
    email: str | None = None
    metadata: dict[str, Any] = field(default_factory=dict)


class SigningKeyResolver(Protocol):
    def key_for(self, token: str) -> PyJWK: ...


class _JwksClient(PyJWKClient):
    def __init__(self, url: str) -> None:
        # Кешируем набор с TTL: отдельные ключи PyJWT кеширует бессрочно.
        super().__init__(url, lifespan=JWKS_CACHE_SECONDS, timeout=5)
        self._retry_at = 0.0

    def fetch_data(self) -> Any:
        # PyJWKClient сериализует загрузки при поиске ключа. После сбоя запросы,
        # ожидающие блокировку, не должны повторять сетевой таймаут один за другим.
        if monotonic() < self._retry_at:
            raise JwksUnavailableError()
        try:
            return super().fetch_data()
        except (jwt.PyJWKClientError, jwt.PyJWKSetError, OSError, TypeError, ValueError):
            self._retry_at = monotonic() + JWKS_RETRY_SECONDS
            raise JwksUnavailableError() from None


class JwksResolver:
    """Ключ подписи по `kid` из JWKS Supabase (сетевой запрос кешируется PyJWKClient)."""

    def __init__(self, jwks_url: str) -> None:
        self._client = _JwksClient(jwks_url)

    def key_for(self, token: str) -> PyJWK:
        return self._client.get_signing_key_from_jwt(token)


class StaticJwksResolver:
    """Ключи из готового JWKS (тесты и локальная разработка)."""

    def __init__(self, jwks: dict[str, Any]) -> None:
        self._keys = {
            key.key_id: key
            for key in jwt.PyJWKSet.from_dict(jwks).keys
            if key.key_id and key.public_key_use in ("sig", None)
        }

    def key_for(self, token: str) -> PyJWK:
        kid = jwt.get_unverified_header(token).get("kid")
        if not isinstance(kid, str) or kid not in self._keys:
            raise InvalidTokenError("unknown signing key")
        return self._keys[kid]


class TokenVerifier:
    def __init__(
        self, supabase_url: str, resolver: SigningKeyResolver | None, hs256_secret: str = ""
    ) -> None:
        self.issuer = f"{supabase_url.rstrip('/')}/auth/v1" if supabase_url else ""
        self._resolver = resolver
        self._hs256_secret = hs256_secret

    @classmethod
    def for_supabase(cls, supabase_url: str, hs256_secret: str = "") -> TokenVerifier:
        resolver = None
        if supabase_url:
            resolver = JwksResolver(f"{supabase_url.rstrip('/')}/auth/v1/.well-known/jwks.json")
        return cls(supabase_url, resolver, hs256_secret)

    def verify(self, token: str) -> AuthUser:
        """Синхронная проверка (JWKS может сходить в сеть) — вызывать из threadpool."""
        try:
            if not self.issuer:
                raise InvalidTokenError("Supabase issuer is not configured")
            header = jwt.get_unverified_header(token)
            alg = header.get("alg")
            if alg == "HS256":
                if not self._hs256_secret:
                    raise InvalidTokenError("HS256 tokens are not accepted")
                key: str | PyJWK = self._hs256_secret
            elif alg in ASYMMETRIC_ALGORITHMS and self._resolver is not None:
                kid = header.get("kid")
                if not isinstance(kid, str) or not kid:
                    raise InvalidTokenError("invalid signing key ID")
                key = self._resolver.key_for(token)
                if alg == "ES256" and not (
                    isinstance(key.key, ec.EllipticCurvePublicKey) and isinstance(key.key.curve, ec.SECP256R1)
                ):
                    raise InvalidTokenError("invalid ES256 signing key")
            else:
                raise InvalidTokenError("unsupported token algorithm")
            claims = jwt.decode(
                token,
                key,
                algorithms=[alg],
                audience=AUDIENCE,
                issuer=self.issuer,
                options={"require": ["exp", "sub", "aud", "iss"], "strict_aud": True},
            )
            if type(claims["exp"]) is not int:
                raise InvalidTokenError("invalid expiry")
            user_id = uuid.UUID(claims["sub"])
        except (jwt.PyJWTError, ValueError, RecursionError):
            raise InvalidTokenError("invalid token") from None
        metadata = claims.get("user_metadata")
        return AuthUser(
            id=user_id,
            email=claims.get("email") if isinstance(claims.get("email"), str) else None,
            metadata=metadata if isinstance(metadata, dict) else {},
        )


# --- токены устройств, приглашений, ссылок: в БД только SHA-256 (ТЗ 4.1, 12) -------------------------


def new_token(nbytes: int = 32) -> str:
    return secrets.token_urlsafe(nbytes)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()
