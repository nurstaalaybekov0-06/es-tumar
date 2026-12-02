"""Проверки Alembic, которые можно выполнить без подключения к PostgreSQL."""

from __future__ import annotations

import re
from io import StringIO

import asyncpg
import pytest
from alembic import command
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import AsyncEngine
from sqlalchemy.schema import CreateIndex, CreateTable

from app.models import Base
from tests.db import EXPECTED_TABLES, alembic_config

OFFLINE_URL = "postgresql+asyncpg://localhost/es_test"


def _table_definitions(sql: str) -> dict[str, list[str]]:
    # При генерации DDL порядок ограничений может различаться.
    return {
        name: sorted(line.strip().removesuffix(",") for line in body.splitlines() if line.strip())
        for name, body in re.findall(r"^CREATE TABLE (\w+) \(\n(.*?)\n\)", sql, re.MULTILINE | re.DOTALL)
    }


def test_offline_upgrade_matches_model_ddl() -> None:
    cfg = alembic_config(OFFLINE_URL)
    cfg.output_buffer = StringIO()
    command.upgrade(cfg, "head", sql=True)
    sql = cfg.output_buffer.getvalue()

    migration_tables = _table_definitions(sql)
    # Колонки, добавленные следующими миграциями (`ALTER TABLE t ADD COLUMN …`), — часть итоговой таблицы.
    for table, column in re.findall(r"^ALTER TABLE (\w+) ADD COLUMN (.+?);$", sql, re.MULTILINE):
        migration_tables[table] = sorted([*migration_tables[table], column.strip()])
    # …и ограничения (`ALTER TABLE t ADD CONSTRAINT …`).
    for table, constraint in re.findall(r"^ALTER TABLE (\w+) ADD (CONSTRAINT .+?);$", sql, re.MULTILINE):
        migration_tables[table] = sorted([*migration_tables[table], constraint.strip()])
    assert set(migration_tables) == EXPECTED_TABLES | {"alembic_version"}
    del migration_tables["alembic_version"]

    dialect = postgresql.dialect()
    model_tables: dict[str, list[str]] = {}
    model_indexes: set[str] = set()
    for table in Base.metadata.sorted_tables:
        model_tables.update(_table_definitions(str(CreateTable(table).compile(dialect=dialect))))
        model_indexes.update(str(CreateIndex(index).compile(dialect=dialect)) for index in table.indexes)
    assert migration_tables == model_tables

    indexes: dict[str, str] = {}
    for statement in re.findall(r"^(?:CREATE (?:UNIQUE )?|DROP )INDEX [^\n]+(?=;$)", sql, re.MULTILINE):
        name = statement.split("INDEX ", 1)[1].split()[0]
        if statement.startswith("DROP "):
            del indexes[name]
        else:
            assert name not in indexes
            indexes[name] = statement
    assert set(indexes.values()) == model_indexes
    assert len(indexes) == len(model_indexes)

    sql = sql.lower()
    assert sql.index("create extension if not exists pgcrypto;") < sql.index("create table care_recipients")
    rls_tables = re.findall(r"^alter table (\w+) enable row level security;$", sql, re.MULTILINE)
    assert set(rls_tables) == EXPECTED_TABLES | {"alembic_version"}
    assert len(rls_tables) == len(EXPECTED_TABLES) + 1
    assert "create policy" not in sql


def test_offline_downgrade_drops_children_before_parents() -> None:
    cfg = alembic_config(OFFLINE_URL)
    cfg.output_buffer = StringIO()
    command.downgrade(cfg, "0001:base", sql=True)
    sql = cfg.output_buffer.getvalue()

    dropped = re.findall(r"^DROP TABLE (\w+);$", sql, re.MULTILINE)
    assert set(dropped) == EXPECTED_TABLES
    assert len(dropped) == len(EXPECTED_TABLES)
    assert "DELETE FROM alembic_version WHERE alembic_version.version_num = '0001';" in sql
    order = {name: position for position, name in enumerate(dropped)}
    for table in Base.metadata.sorted_tables:
        for fk in table.foreign_keys:
            assert order[table.name] < order[fk.column.table.name]
    assert "DROP EXTENSION" not in sql


@pytest.mark.parametrize(("host", "ssl"), [("localhost", "disable"), ("pooler.example.com", "require")])
def test_alembic_normalizes_url_and_disposes_engine_on_connection_failure(
    host: str, ssl: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def connect(**kwargs: object) -> asyncpg.Connection:
        assert kwargs["database"] == "es_test"
        assert kwargs["password"] == "p@ss/word"
        assert kwargs["ssl"] == ssl
        assert "sslmode" not in kwargs
        raise ConnectionRefusedError

    dispose = AsyncEngine.dispose
    disposed = False

    async def record_disposal(engine: AsyncEngine) -> None:
        nonlocal disposed
        disposed = True
        await dispose(engine)

    monkeypatch.setattr(asyncpg, "connect", connect)
    monkeypatch.setattr(AsyncEngine, "dispose", record_disposal)
    monkeypatch.setenv("DATABASE_URL", "postgresql://localhost/other_db")
    cfg = alembic_config(f"postgresql://u:p%40ss%2Fword@{host}/es_test?sslmode=disable")

    with pytest.raises(ConnectionRefusedError):
        command.upgrade(cfg, "head")
    assert disposed
