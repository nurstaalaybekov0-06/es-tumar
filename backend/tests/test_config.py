from __future__ import annotations

import pytest

from app.config import database_connect_args, normalize_database_url
from tests.conftest import make_settings


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("postgresql://u:p@h:5432/db", "postgresql+asyncpg://u:p@h:5432/db"),
        ("postgres://u:p@h:5432/db", "postgresql+asyncpg://u:p@h:5432/db"),
        ("postgresql+asyncpg://u:p@h:5432/db", "postgresql+asyncpg://u:p@h:5432/db"),
        ("  postgresql://u@h/db  ", "postgresql+asyncpg://u@h/db"),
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


def test_frontend_origins_parsed() -> None:
    s = make_settings(FRONTEND_ORIGINS=" http://localhost:5173 , https://es.vercel.app/ ,")
    assert s.frontend_origins == ["http://localhost:5173", "https://es.vercel.app"]
