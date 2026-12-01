"""Тесты планировщика с БД используют те же фикстуры, что и тесты API."""

from tests.api.conftest import _reset_rate_limits, clean_db, migrated_db  # noqa: F401
