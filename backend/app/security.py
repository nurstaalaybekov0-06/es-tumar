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
from typing import Any, Protocol

import jwt
from jwt import PyJWKClient

AUDIENCE = "authenticated"
ASYMMETRIC_ALGORITHMS = ["ES256", "RS256"]
JWKS_CACHE_SECONDS = 600
LEEWAY_SECONDS = 30


class InvalidTokenError(Exception):
    """Токен отсутствует, подделан, просрочен или выписан не тем проектом."""


@dataclass(frozen=True)
class AuthUser:
    id: uuid.UUID
    email: str | None = None
    metadata: dict[str, Any] = field(default_factory=dict)


class SigningKeyResolver(Protocol):
    def key_for(self, token: str) -> Any: ...


class JwksResolver:
    """Ключ подписи по `kid` из JWKS Supabase (сетевой запрос кешируется PyJWKClient)."""

    def __init__(self, jwks_url: str) -> None:
        self._client = PyJWKClient(jwks_url, cache_keys=True, lifespan=JWKS_CACHE_SECONDS, timeout=5)

    def key_for(self, token: str) -> Any:
        return self._client.get_signing_key_from_jwt(token).key


class StaticJwksResolver:
    """Ключи из готового JWKS (тесты и локальная разработка)."""

    def __init__(self, jwks: dict[str, Any]) -> None:
        self._keys = {k.key_id: k.key for k in jwt.PyJWKSet.from_dict(jwks).keys}

    def key_for(self, token: str) -> Any:
        kid = jwt.get_unverified_header(token).get("kid")
        if kid not in self._keys:
            raise InvalidTokenError("unknown signing key")
        return self._keys[kid]


class TokenVerifier:
    def __init__(
        self, supabase_url: str, resolver: SigningKeyResolver | None, hs256_secret: str = ""
    ) -> None:
        self.issuer = f"{supabase_url.rstrip('/')}/auth/v1"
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
            alg = jwt.get_unverified_header(token).get("alg")
            if alg == "HS256":
                if not self._hs256_secret:
                    raise InvalidTokenError("HS256 tokens are not accepted")
                key: Any = self._hs256_secret
                algorithms = ["HS256"]
            elif alg in ASYMMETRIC_ALGORITHMS and self._resolver is not None:
                key = self._resolver.key_for(token)
                algorithms = [alg]
            else:
                raise InvalidTokenError("unsupported token algorithm")
            claims = jwt.decode(
                token,
                key,
                algorithms=algorithms,
                audience=AUDIENCE,
                issuer=self.issuer,
                leeway=LEEWAY_SECONDS,
                options={"require": ["exp", "sub", "aud", "iss"]},
            )
            user_id = uuid.UUID(str(claims["sub"]))
        except InvalidTokenError:
            raise
        except (jwt.PyJWTError, ValueError, KeyError) as exc:
            raise InvalidTokenError("invalid token") from exc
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
