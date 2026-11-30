from __future__ import annotations

from pathlib import Path

import asyncpg
import pytest
from asyncpg import Connection
from pydantic import ValidationError
from sqlalchemy.engine import make_url

from app.config import Settings, database_connect_args, normalize_database_url
from app.db import create_engine
from tests.conftest import _test_database_url, make_settings


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("postgresql://u:p@h:5432/db", "postgresql+asyncpg://u:p@h:5432/db"),
        ("postgres://u:p@h:5432/db", "postgresql+asyncpg://u:p@h:5432/db"),
        ("postgresql+asyncpg://u:p@h:5432/db", "postgresql+asyncpg://u:p@h:5432/db"),
        ("  postgresql://u@h/db  ", "postgresql+asyncpg://u@h/db"),
        ("POSTGRESQL://u:p%40ss%2Fword@h/db", "postgresql+asyncpg://u:p%40ss%2Fword@h/db"),
    ],
)
def test_normalize_database_url(raw: str, expected: str) -> None:
    assert normalize_database_url(raw) == expected


def test_settings_normalize_url_on_load() -> None:
    s = make_settings(DATABASE_URL="postgresql://postgres.ref:pw@aws-0-eu.pooler.supabase.com:5432/postgres")
    assert s.DATABASE_URL.startswith("postgresql+asyncpg://")


def test_ssl_required_for_remote_hosts_only() -> None:
    assert database_connect_args("postgresql+asyncpg://u:p@aws-0-eu.pooler.supabase.com:5432/postgres") == {
        "ssl": "require"
    }
    assert database_connect_args("postgresql+asyncpg://u:p@localhost:5432/es") == {}
    assert database_connect_args("postgresql+asyncpg://u:p@127.0.0.1:5432/es") == {}


@pytest.mark.parametrize(
    "url",
    [
        "postgresql+asyncpg://u:p@[::1]:5432/es",
        "postgresql+asyncpg://u:p@127.0.0.2:5432/es",
        "postgresql+asyncpg://u:p@LOCALHOST:5432/es",
        "postgresql+asyncpg://u:p@/es?host=/tmp",
        "postgresql+asyncpg://u:p@pooler.example.com/es?host=localhost:5432",
    ],
)
def test_local_database_does_not_require_tls(url: str) -> None:
    assert database_connect_args(url) == {}


@pytest.mark.parametrize(
    "url",
    [
        "postgresql+asyncpg://u:p@localhost/es?host=pooler.example.com:5432",
        "postgresql+asyncpg://u:p@/es?host=localhost:5432&host=pooler.example.com:5432",
    ],
)
def test_tls_uses_actual_database_hosts(url: str) -> None:
    assert database_connect_args(url) == {"ssl": "require"}


def test_tls_for_database_host_from_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    url = "postgresql+asyncpg://u:p@/es"
    monkeypatch.setenv("PGHOST", "localhost:5432")
    assert database_connect_args(url) == {}
    monkeypatch.setenv("PGHOST", "pooler.example.com:5432")
    assert database_connect_args(url) == {"ssl": "require"}


@pytest.mark.parametrize(("host", "ssl"), [("localhost", "disable"), ("pooler.example.com", "require")])
async def test_engine_translates_sslmode_and_limits_pool(
    host: str, ssl: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def connect(**kwargs: object) -> Connection:
        assert kwargs["ssl"] == ssl
        assert "sslmode" not in kwargs
        assert kwargs["password"] == "p@ss/word"
        raise ConnectionRefusedError

    monkeypatch.setattr(asyncpg, "connect", connect)
    settings = make_settings(DATABASE_URL=f"postgres://u:p%40ss%2Fword@{host}/es?sslmode=disable")
    engine = create_engine(settings)
    try:
        assert engine.pool.size() == 5
        assert engine.sync_engine.hide_parameters is True
        assert make_url(settings.DATABASE_URL).password == "p@ss/word"
        with pytest.raises(ConnectionRefusedError):
            await engine.connect()
    finally:
        await engine.dispose()


def test_settings_hide_secrets_and_invalid_database_url() -> None:
    settings = make_settings(
        DATABASE_URL="postgresql://u:db_secret@localhost/es",
        SUPABASE_SECRET_KEY="supabase_secret",
        CRON_SECRET="cron_secret",
    )
    assert all(secret not in repr(settings) for secret in ("db_secret", "supabase_secret", "cron_secret"))
    with pytest.raises(ValidationError, match="DATABASE_URL") as error:
        make_settings(DATABASE_URL="mysql://u:db_secret@localhost/es")
    assert "db_secret" not in str(error.value)


@pytest.mark.parametrize("size", [0, -1])
def test_pool_size_must_be_positive(size: int) -> None:
    with pytest.raises(ValidationError, match="DATABASE_POOL_SIZE"):
        make_settings(DATABASE_POOL_SIZE=size)


def test_groq_models_are_defined_by_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("GROQ_STT_MODEL", raising=False)
    monkeypatch.setenv("GROQ_LLM_MODEL", "configured-model")
    settings = make_settings()
    assert settings.GROQ_STT_MODEL == ""
    assert settings.GROQ_LLM_MODEL == "configured-model"


def test_example_settings_load_without_test_database(monkeypatch: pytest.MonkeyPatch) -> None:
    example = Path(__file__).resolve().parents[1] / ".env.example"
    monkeypatch.delenv("TEST_DATABASE_URL", raising=False)
    monkeypatch.delenv("FRONTEND_ORIGINS", raising=False)
    assert Settings(_env_file=example).frontend_origins == ["http://localhost:5173"]
    assert _test_database_url(example) is None


def test_frontend_origins_parsed() -> None:
    s = make_settings(FRONTEND_ORIGINS=" http://localhost:5173 , https://ES.vercel.app:443/ ,")
    assert s.frontend_origins == ["http://localhost:5173", "https://es.vercel.app"]


def test_frontend_origins_can_be_empty() -> None:
    assert make_settings(FRONTEND_ORIGINS=" , , ").frontend_origins == []


@pytest.mark.parametrize(
    "origin", ["*", "null", "https://*.example.com", "https://example.com/path", "https://user@example.com"]
)
def test_frontend_origins_reject_non_origins(origin: str) -> None:
    with pytest.raises(ValidationError, match="explicit HTTP"):
        make_settings(FRONTEND_ORIGINS=f"http://localhost:5173,{origin}")


def test_test_database_url_respects_dotenv_and_process_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    file = tmp_path / ".env"
    monkeypatch.delenv("TEST_DATABASE_URL", raising=False)
    assert _test_database_url(file) is None
    file.write_text('export TEST_DATABASE_URL = "postgres://u@localhost/es_test" # local\n')
    assert _test_database_url(file) == "postgresql+asyncpg://u@localhost/es_test"
    monkeypatch.setenv("TEST_DATABASE_URL", "postgresql://u@localhost/other_test?sslmode=disable")
    assert _test_database_url(file) == "postgresql+asyncpg://u@localhost/other_test?ssl=disable"
    monkeypatch.setenv("TEST_DATABASE_URL", "")
    assert _test_database_url(file) is None
