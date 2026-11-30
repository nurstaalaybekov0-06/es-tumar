"""Задача 2.1: проверка JWT Supabase через JWKS (ТЗ 4.1, 14.2) и хеши токенов."""

from __future__ import annotations

import uuid

import jwt
import pytest

from app.security import InvalidTokenError, hash_token, new_token
from tests.auth import ISSUER, foreign_key, make_token, verifier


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
        pytest.param(lambda: make_token(aud="anon"), id="чужой aud"),
        pytest.param(lambda: make_token(iss="https://other.supabase.co/auth/v1"), id="чужой iss"),
        pytest.param(lambda: make_token(key=foreign_key()), id="неверная подпись"),
        pytest.param(lambda: make_token(kid="unknown"), id="неизвестный kid"),
        pytest.param(lambda: make_token(sub="not-a-uuid"), id="sub не uuid"),
        pytest.param(lambda: make_token(alg="HS256", key="x" * 32), id="HS256 без секрета"),
        pytest.param(lambda: "not.a.jwt", id="мусор"),
    ],
)
def test_rejected_tokens(token) -> None:
    with pytest.raises(InvalidTokenError):
        verifier().verify(token())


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


def test_token_hash_is_sha256_and_tokens_are_random() -> None:
    a, b = new_token(), new_token()
    assert a != b and len(a) >= 40
    assert len(hash_token(a)) == 64 and hash_token(a) != a
    assert hash_token(a) == hash_token(a)
