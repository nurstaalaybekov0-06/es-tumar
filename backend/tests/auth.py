"""Тестовые JWT Supabase: свой ключ ES256 и JWKS, без сети."""

from __future__ import annotations

import json
import time
import uuid
from typing import Any

import jwt
from cryptography.hazmat.primitives.asymmetric import ec
from jwt.algorithms import ECAlgorithm

from app.security import StaticJwksResolver, TokenVerifier

SUPABASE_URL = "https://test-project.supabase.co"
ISSUER = f"{SUPABASE_URL}/auth/v1"
KID = "test-key-1"

_PRIVATE = ec.generate_private_key(ec.SECP256R1())
_OTHER = ec.generate_private_key(ec.SECP256R1())


def jwks() -> dict[str, Any]:
    jwk = json.loads(ECAlgorithm.to_jwk(_PRIVATE.public_key()))
    jwk.update({"kid": KID, "alg": "ES256", "use": "sig"})
    return {"keys": [jwk]}


def verifier(hs256_secret: str = "") -> TokenVerifier:
    return TokenVerifier(SUPABASE_URL, StaticJwksResolver(jwks()), hs256_secret)


def make_token(
    sub: uuid.UUID | str | None = None,
    *,
    exp_in: int = 3600,
    aud: str = "authenticated",
    iss: str = ISSUER,
    kid: Any = KID,
    key: Any = None,
    alg: str = "ES256",
    email: str | None = "family@example.com",
    metadata: dict[str, Any] | None = None,
    claims_overrides: dict[str, Any] | None = None,
    omit_claim: str | None = None,
) -> str:
    now = int(time.time())
    claims: dict[str, Any] = {
        "sub": str(sub or uuid.uuid4()),
        "aud": aud,
        "iss": iss,
        "iat": now,
        "exp": now + exp_in,
        "role": "authenticated",
    }
    if email:
        claims["email"] = email
    if metadata is not None:
        claims["user_metadata"] = metadata
    if claims_overrides:
        claims.update(claims_overrides)
    if omit_claim:
        claims.pop(omit_claim)
    signing = key if key is not None else _PRIVATE
    return jwt.encode(claims, signing, algorithm=alg, headers={"kid": kid} if kid is not None else None)


def foreign_key() -> Any:
    """Чужой ключ ES256 — подпись не сойдётся с JWKS."""
    return _OTHER


def auth_header(user_id: uuid.UUID, **kw: Any) -> dict[str, str]:
    return {"Authorization": f"Bearer {make_token(user_id, **kw)}"}
