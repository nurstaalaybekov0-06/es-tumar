"""Файлы в Supabase Storage (ТЗ 9, 12): один приватный bucket, доступ — подписанными URL от бэкенда.

На диск сервера ничего не сохраняем (Render — эфемерная ФС). Без настроек Supabase хранилище недоступно,
кроме удаления (no-op), чтобы удаление подопечного работало и локально.
"""

from __future__ import annotations

import logging
from typing import Protocol

import httpx

logger = logging.getLogger(__name__)
LIST_PAGE = 1000


class Storage(Protocol):
    async def delete_prefix(self, prefix: str) -> int:
        """Удалить все объекты с префиксом; вернуть их количество."""
        ...


def recipient_prefix(recipient_id: object) -> str:
    return f"recipients/{recipient_id}/"


class NullStorage:
    """Хранилище не настроено (локальная разработка, тесты без Supabase)."""

    async def delete_prefix(self, prefix: str) -> int:
        logger.info("storage is not configured; skip delete_prefix")
        return 0


class SupabaseStorage:
    def __init__(
        self, supabase_url: str, secret_key: str, bucket: str, client: httpx.AsyncClient | None = None
    ) -> None:
        self._base = f"{supabase_url.rstrip('/')}/storage/v1"
        self._bucket = bucket
        self._headers = {"Authorization": f"Bearer {secret_key}", "apikey": secret_key}
        self._client = client

    async def _request(self, method: str, url: str, json: object) -> httpx.Response:
        if self._client is not None:
            return await self._client.request(method, url, json=json, headers=self._headers)
        async with httpx.AsyncClient(timeout=15) as client:
            return await client.request(method, url, json=json, headers=self._headers)

    async def _list_files(self, prefix: str) -> list[str]:
        """Рекурсивный обход «папок» Storage (list отдаёт и файлы, и подпапки)."""
        files: list[str] = []
        folders = [prefix.rstrip("/")]
        while folders:
            folder = folders.pop()
            offset = 0
            while True:
                resp = await self._request(
                    "POST",
                    f"{self._base}/object/list/{self._bucket}",
                    {"prefix": folder, "limit": LIST_PAGE, "offset": offset},
                )
                resp.raise_for_status()
                items = resp.json()
                for item in items:
                    path = f"{folder}/{item['name']}"
                    # У «папок» нет id и метаданных.
                    if item.get("id") is None:
                        folders.append(path)
                    else:
                        files.append(path)
                if len(items) < LIST_PAGE:
                    break
                offset += LIST_PAGE
        return files

    async def delete_prefix(self, prefix: str) -> int:
        files = await self._list_files(prefix)
        for start in range(0, len(files), LIST_PAGE):
            batch = files[start : start + LIST_PAGE]
            resp = await self._request("DELETE", f"{self._base}/object/{self._bucket}", {"prefixes": batch})
            resp.raise_for_status()
        return len(files)


def create_storage(supabase_url: str, secret_key: str, bucket: str) -> Storage:
    if supabase_url and secret_key:
        return SupabaseStorage(supabase_url, secret_key, bucket)
    return NullStorage()
