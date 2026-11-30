"""Файлы в Supabase Storage (ТЗ 9, 12): один приватный bucket, доступ — подписанными URL от бэкенда.

На диск сервера ничего не сохраняем (Render — эфемерная ФС).
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncIterator
from contextlib import aclosing
from typing import Protocol

import httpx

LIST_PAGE = 1000
DELETE_BATCH = 1000
REQUEST_TIMEOUT_S = 15
DELETE_TIMEOUT_S = 30


class StorageError(Exception):
    pass


class Storage(Protocol):
    async def delete_prefix(self, prefix: str) -> int:
        """Удалить все объекты с префиксом; вернуть их количество."""
        ...


def recipient_prefix(recipient_id: uuid.UUID) -> str:
    return f"recipients/{recipient_id}/"


class UnconfiguredStorage:
    def __init__(self, allow_delete: bool) -> None:
        self._allow_delete = allow_delete

    async def delete_prefix(self, prefix: str) -> int:
        if not self._allow_delete:
            raise StorageError("Storage is not configured")
        return 0


class SupabaseStorage:
    def __init__(
        self, supabase_url: str, secret_key: str, bucket: str, client: httpx.AsyncClient | None = None
    ) -> None:
        self._base = f"{supabase_url.rstrip('/')}/storage/v1"
        self._bucket = bucket
        self._headers = {"apikey": secret_key}
        if not secret_key.startswith("sb_secret_"):
            self._headers["Authorization"] = f"Bearer {secret_key}"
        self._client = client

    async def _iter_files(self, client: httpx.AsyncClient, folder: str) -> AsyncIterator[str]:
        folders = [folder]
        while folders:
            folder = folders.pop()
            offset = 0
            while True:
                resp = await client.post(
                    f"{self._base}/object/list/{self._bucket}",
                    headers=self._headers,
                    json={
                        "prefix": folder,
                        "limit": LIST_PAGE,
                        "offset": offset,
                        "sortBy": {"column": "name", "order": "asc"},
                    },
                )
                resp.raise_for_status()
                items = resp.json()
                if not isinstance(items, list):
                    raise StorageError("Invalid Storage list response")
                if not items:
                    break
                for item in items:
                    if not isinstance(item, dict) or "id" not in item:
                        raise StorageError("Invalid Storage list entry")
                    name = item.get("name")
                    if not isinstance(name, str) or name in {"", ".", ".."} or "/" in name:
                        raise StorageError("Invalid Storage entry name")
                    path = f"{folder}/{name}"
                    if item["id"] is None:  # В list у папок id = null.
                        folders.append(path)
                    else:
                        yield path
                offset += len(items)

    async def delete_prefix(self, prefix: str) -> int:
        folder = prefix.rstrip("/")
        if not folder:
            raise StorageError("Storage prefix is empty")
        async with asyncio.timeout(DELETE_TIMEOUT_S):
            if self._client is not None:
                return await self._delete_files(self._client, folder)
            async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT_S) as client:
                return await self._delete_files(client, folder)

    async def _delete_files(self, client: httpx.AsyncClient, folder: str) -> int:
        # Собираем список до удаления, чтобы смещение страниц не менялось из-за наших удалений.
        files = [path async for path in self._iter_files(client, folder)]
        for start in range(0, len(files), DELETE_BATCH):
            resp = await client.request(
                "DELETE",
                f"{self._base}/object/{self._bucket}",
                headers=self._headers,
                json={"prefixes": files[start : start + DELETE_BATCH]},
            )
            resp.raise_for_status()
        if files:
            # Успешный HTTP-ответ сам по себе не подтверждает удаление каждого объекта.
            async with aclosing(self._iter_files(client, folder)) as files_left:
                if await anext(files_left, None) is not None:
                    raise StorageError("Files remain under Storage prefix")
        return len(files)


def create_storage(
    supabase_url: str, secret_key: str, bucket: str, *, allow_unconfigured: bool = False
) -> Storage:
    supabase_url, secret_key, bucket = supabase_url.strip(), secret_key.strip(), bucket.strip()
    if supabase_url and secret_key and bucket:
        return SupabaseStorage(supabase_url, secret_key, bucket)
    return UnconfiguredStorage(allow_delete=allow_unconfigured and not supabase_url and not secret_key)
