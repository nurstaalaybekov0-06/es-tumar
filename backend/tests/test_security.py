"""Задача 2.1: проверка JWT Supabase через JWKS (ТЗ 4.1, 14.2) и хеши токенов."""

from __future__ import annotations

import json
import uuid
from io import BytesIO
from types import SimpleNamespace
from urllib.error import URLError
from urllib.request import OpenerDirector, Request

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from jwt.algorithms import RSAAlgorithm

from app.security import (
    JWKS_CACHE_SECONDS,
    JWKS_RETRY_SECONDS,
    InvalidTokenError,
    JwksUnavailableError,
    StaticJwksResolver,
    TokenVerifier,
    hash_token,
    new_token,
)
from tests.auth import ISSUER, KID, SUPABASE_URL, foreign_key, jwks, make_token, verifier


def test_valid_es256_token() -> None:
    uid = uuid.uuid4()
    user = verifier().verify(make_token(uid, metadata={"full_name": "Нурлан"}))
    assert user.id == uid
    assert user.email == "family@example.com"
    assert user.metadata == {"full_name": "Нурлан"}


@pytest.mark.parametrize(
    "token",
    [
        pytest.param(lambda: make_token(exp_in=-3600), id="просрочен"),
        pytest.param(lambda: make_token(exp_in=-1), id="только что просрочен"),
        pytest.param(lambda: make_token(aud="anon"), id="чужой aud"),
        pytest.param(lambda: make_token(claims_overrides={"aud": ["authenticated"]}), id="aud-массив"),
        pytest.param(lambda: make_token(iss="https://other.supabase.co/auth/v1"), id="чужой iss"),
        pytest.param(lambda: make_token(key=foreign_key()), id="неверная подпись"),
        pytest.param(lambda: make_token(kid="unknown"), id="неизвестный kid"),
        pytest.param(lambda: make_token(kid=None), id="нет kid"),
        pytest.param(lambda: make_token(kid=""), id="пустой kid"),
        pytest.param(lambda: make_token(sub="not-a-uuid"), id="sub не uuid"),
        pytest.param(lambda: make_token(claims_overrides={"sub": 123}), id="sub не строка"),
        pytest.param(lambda: make_token(claims_overrides={"exp": str(2**31)}), id="exp не число"),
        pytest.param(lambda: make_token(alg="HS256", key="x" * 32), id="HS256 без секрета"),
        pytest.param(lambda: "not.a.jwt", id="мусор"),
    ],
)
def test_rejected_tokens(token) -> None:
    with pytest.raises(InvalidTokenError):
        verifier().verify(token())


@pytest.mark.parametrize("claim", ["exp", "sub", "aud", "iss"])
def test_required_claims(claim: str) -> None:
    with pytest.raises(InvalidTokenError):
        verifier().verify(make_token(omit_claim=claim))


def test_rs256_and_key_algorithm() -> None:
    private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    uid = uuid.uuid4()
    key = json.loads(RSAAlgorithm.to_jwk(private.public_key()))
    key.update(kid=KID, use="sig", alg="RS256")
    token = make_token(uid, alg="RS256", key=private)
    assert TokenVerifier(SUPABASE_URL, StaticJwksResolver({"keys": [key]})).verify(token).id == uid

    key["alg"] = "RS512"
    with pytest.raises(InvalidTokenError):
        TokenVerifier(SUPABASE_URL, StaticJwksResolver({"keys": [key]})).verify(token)


def test_alg_none_rejected() -> None:
    raw = jwt.encode(
        {"sub": str(uuid.uuid4()), "aud": "authenticated", "iss": ISSUER, "exp": 2**31},
        None,
        algorithm="none",
    )
    with pytest.raises(InvalidTokenError):
        verifier().verify(raw)


def test_hs256_accepted_only_with_secret() -> None:
    secret = "legacy-jwt-secret-for-tests-0123456789"
    uid = uuid.uuid4()
    token = make_token(uid, alg="HS256", key=secret)
    assert verifier(hs256_secret=secret).verify(token).id == uid
    with pytest.raises(InvalidTokenError):
        verifier(hs256_secret="another-secret-0123456789-abcdef").verify(token)
    with pytest.raises(InvalidTokenError):
        TokenVerifier.for_supabase("", secret).verify(make_token(alg="HS256", key=secret, iss="/auth/v1"))


def test_jwks_key_expires_with_cached_set(monkeypatch: pytest.MonkeyPatch) -> None:
    token = make_token()
    clock = 0.0
    requests: list[str] = []
    original_set = jwks()
    rotated_set = jwks()
    rotated_set["keys"][0]["kid"] = "rotated"

    def open_jwks(_: OpenerDirector, req: Request, timeout: float) -> BytesIO:
        assert timeout > 0
        requests.append(req.full_url)
        payload = original_set if clock < JWKS_CACHE_SECONDS else rotated_set
        return BytesIO(json.dumps(payload).encode())

    monkeypatch.setattr("urllib.request.OpenerDirector.open", open_jwks)
    fake_time = SimpleNamespace(monotonic=lambda: clock)
    monkeypatch.setattr("jwt.api_jwk.time", fake_time)
    monkeypatch.setattr("jwt.jwk_set_cache.time", fake_time)
    validator = TokenVerifier.for_supabase(SUPABASE_URL)
    validator.verify(token)
    clock = JWKS_CACHE_SECONDS - 1
    validator.verify(token)
    assert requests == [f"{ISSUER}/.well-known/jwks.json"]

    clock = JWKS_CACHE_SECONDS + 1
    with pytest.raises(InvalidTokenError):
        validator.verify(token)
    assert len(requests) == 2
    validator.verify(make_token(kid="rotated"))
    assert len(requests) == 2


def test_jwks_recovers_after_network_failure(monkeypatch: pytest.MonkeyPatch) -> None:
    token = make_token()
    clock = 0.0
    requests = 0

    def open_jwks(_: OpenerDirector, req: Request, timeout: float) -> BytesIO:
        nonlocal requests
        requests += 1
        if requests == 1:
            raise URLError("offline")
        return BytesIO(json.dumps(jwks()).encode())

    monkeypatch.setattr("urllib.request.OpenerDirector.open", open_jwks)
    monkeypatch.setattr("app.security.monotonic", lambda: clock)
    validator = TokenVerifier.for_supabase(SUPABASE_URL)
    for _ in range(2):
        with pytest.raises(JwksUnavailableError):
            validator.verify(token)
    assert requests == 1

    clock = JWKS_RETRY_SECONDS
    validator.verify(token)
    assert requests == 2


def test_token_hash_is_sha256_and_tokens_are_random() -> None:
    a, b = new_token(), new_token()
    assert a != b and len(a) >= 40
    assert len(hash_token(a)) == 64 and hash_token(a) != a
    assert hash_token(a) == hash_token(a)
