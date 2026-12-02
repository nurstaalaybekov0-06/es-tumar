"""Отправка уведомлений кругу заботы в Telegram (ТЗ 8.8).

Прямые вызовы Bot API через `httpx` (ТЗ 8.8.1). Сервис заменяется в тестах (`app.state.telegram`).
`TELEGRAM_MODE=off` или пустой токен — сообщения пишутся в лог.
"""

from __future__ import annotations

import asyncio
import logging
import uuid
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, Protocol

import httpx
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.i18n.findings import LANGS, Lang
from app.i18n.telegram import render
from app.models import Alert, CareCircleMember, CareRecipient, Profile, TelegramLink

logger = logging.getLogger(__name__)
MAX_CONCURRENT_SENDS = 10  # ТЗ 8.7.3
API_BASE = "https://api.telegram.org"
POLL_TIMEOUT_S = 30  # long polling getUpdates (ТЗ 8.8.1)
REQUEST_TIMEOUT_S = 10
ALLOWED_UPDATES = ["message"]  # ТЗ 8.8.1
MAX_MESSAGE_LENGTH = 4096  # предел текста `sendMessage`
OUTBOX_DELAY_NOTE_AFTER = timedelta(minutes=5)  # ТЗ 10.6
MAX_LOCATION_ACCURACY_M = 1500  # предел `horizontal_accuracy` в Bot API


class TelegramSender(Protocol):
    async def send_message(self, chat_id: int, text: str) -> None: ...

    async def send_location(
        self, chat_id: int, lat: float, lng: float, accuracy_m: float | None = None
    ) -> None: ...

    async def send_document(
        self, chat_id: int, filename: str, content: bytes, caption: str | None = None
    ) -> None: ...


class LogTelegramSender:
    """`TELEGRAM_MODE=off`: пишет в лог тип отправки без персональных данных (ТЗ 12)."""

    async def send_message(self, chat_id: int, text: str) -> None:
        logger.info("TELEGRAM_OFF message")

    async def send_location(
        self, chat_id: int, lat: float, lng: float, accuracy_m: float | None = None
    ) -> None:
        logger.info("TELEGRAM_OFF location")

    async def send_document(
        self, chat_id: int, filename: str, content: bytes, caption: str | None = None
    ) -> None:
        logger.info("TELEGRAM_OFF document (%d bytes)", len(content))


class TelegramApiError(Exception):
    """Ошибка Bot API или сети. В тексте нет URL: в нём токен бота."""

    def __init__(self, method: str, code: int | None, description: str, retry_after: int | None = None):
        super().__init__(f"{method}: {code} {description}")
        self.method = method
        self.code = code
        self.retry_after = retry_after


class BotApi:
    """Bot API через `httpx`: `sendMessage`, `sendLocation`, `sendDocument`, вебхук и `getUpdates`."""

    def __init__(self, token: str, client: httpx.AsyncClient | None = None, base_url: str = API_BASE) -> None:
        self._url = f"{base_url}/bot{token}/"
        self._client = client or httpx.AsyncClient(timeout=REQUEST_TIMEOUT_S)

    async def aclose(self) -> None:
        await self._client.aclose()

    async def call(
        self,
        method: str,
        params: dict[str, Any] | None = None,
        *,
        files: dict[str, tuple[str, bytes, str]] | None = None,
        http_timeout: float | None = None,
    ) -> Any:
        values = {k: v for k, v in (params or {}).items() if v is not None}
        try:
            if files:
                response = await self._client.post(
                    self._url + method,
                    data={k: str(v) for k, v in values.items()},
                    files=files,
                    timeout=http_timeout or REQUEST_TIMEOUT_S,
                )
            else:
                response = await self._client.post(
                    self._url + method, json=values, timeout=http_timeout or REQUEST_TIMEOUT_S
                )
        except (httpx.HTTPError, httpx.InvalidURL, ValueError) as exc:
            # `from None`: в цепочке исключений httpx есть URL с токеном.
            raise TelegramApiError(method, None, type(exc).__name__) from None
        try:
            body = response.json()
        except (ValueError, RecursionError):
            raise TelegramApiError(method, response.status_code, "invalid response") from None
        if not response.is_success or not isinstance(body, dict) or body.get("ok") is not True:
            body = body if isinstance(body, dict) else {}
            parameters = body.get("parameters")
            retry = parameters.get("retry_after") if isinstance(parameters, dict) else None
            code = body.get("error_code")
            # Telegram может повторить входные данные в ошибке. В логах нужен только код.
            raise TelegramApiError(
                method,
                code if type(code) is int and 100 <= code <= 599 else response.status_code,
                "Bot API error",
                retry if type(retry) is int and 0 < retry <= 2**31 - 1 else None,
            )
        return body.get("result")

    async def send_message(self, chat_id: int, text: str) -> None:
        await self.call(
            "sendMessage",
            {"chat_id": chat_id, "text": text, "link_preview_options": {"is_disabled": True}},
        )

    async def send_location(
        self, chat_id: int, lat: float, lng: float, accuracy_m: float | None = None
    ) -> None:
        accuracy = None
        if accuracy_m is not None and accuracy_m >= 0:
            accuracy = min(float(accuracy_m), MAX_LOCATION_ACCURACY_M)
        await self.call(
            "sendLocation",
            {"chat_id": chat_id, "latitude": lat, "longitude": lng, "horizontal_accuracy": accuracy},
        )

    async def send_document(
        self, chat_id: int, filename: str, content: bytes, caption: str | None = None
    ) -> None:
        await self.call(
            "sendDocument",
            {"chat_id": chat_id, "caption": caption},
            files={"document": (filename, content, "application/pdf")},
        )

    async def set_webhook(self, url: str, secret: str) -> None:
        result = await self.call(
            "setWebhook", {"url": url, "secret_token": secret, "allowed_updates": ALLOWED_UPDATES}
        )
        if result is not True:
            raise TelegramApiError("setWebhook", None, "invalid result")

    async def delete_webhook(self) -> None:
        if await self.call("deleteWebhook") is not True:
            raise TelegramApiError("deleteWebhook", None, "invalid result")

    async def get_updates(self, offset: int | None, poll_s: int = POLL_TIMEOUT_S) -> list[dict]:
        result = await self.call(
            "getUpdates",
            {"offset": offset, "timeout": poll_s, "allowed_updates": ALLOWED_UPDATES},
            http_timeout=poll_s + REQUEST_TIMEOUT_S,
        )
        if not isinstance(result, list):
            raise TelegramApiError("getUpdates", None, "invalid result")
        return [u for u in result if isinstance(u, dict)]


def create_sender(settings: Settings) -> TelegramSender:
    if settings.TELEGRAM_MODE == "off":
        return LogTelegramSender()
    if not settings.TELEGRAM_BOT_TOKEN:
        logger.warning("TELEGRAM_TOKEN_MISSING mode=%s, logging instead", settings.TELEGRAM_MODE)
        return LogTelegramSender()
    return BotApi(settings.TELEGRAM_BOT_TOKEN)


def is_delayed(client_ts: datetime | None, received_at: datetime) -> bool:
    """Запрос из outbox пришёл позже 5 минут — сообщение получает пометку (ТЗ 10.6)."""
    return client_ts is not None and received_at - client_ts > OUTBOX_DELAY_NOTE_AFTER


@dataclass(frozen=True)
class Outgoing:
    """Сообщение кругу заботы: шаблон из `app/i18n/telegram.py`.

    Если указана тревога, после отправки у неё ставится `telegram_sent_at`. `location` — точка
    для `sendLocation` после текста, `delayed` — пометка «отправлено с задержкой» (ТЗ 10.6).
    """

    recipient_id: uuid.UUID
    template: str
    params: dict = field(default_factory=dict)
    alert_id: uuid.UUID | None = None
    location: tuple[float, float, float | None] | None = None
    delayed: bool = False


async def deliver(session: AsyncSession, sender: TelegramSender, messages: list[Outgoing]) -> int:
    """Отправить после коммита: всем участникам круга с привязанным Telegram, на языке профиля.

    Ошибка одного чата не мешает остальным. Возвращает число отправленных сообщений.
    """
    if not messages:
        return 0
    chats = await session.execute(
        select(
            CareCircleMember.recipient_id, TelegramLink.chat_id, Profile.locale, CareRecipient.display_name
        )
        .select_from(TelegramLink)
        .join(CareCircleMember, CareCircleMember.user_id == TelegramLink.user_id)
        .join(CareRecipient, CareRecipient.id == CareCircleMember.recipient_id)
        .outerjoin(Profile, Profile.id == TelegramLink.user_id)
        .where(
            CareCircleMember.recipient_id.in_({m.recipient_id for m in messages}),
            TelegramLink.chat_id > 0,  # только личные чаты, в том числе для старых привязок
        )
        .order_by(TelegramLink.chat_id)
    )
    targets: dict[uuid.UUID, list[tuple[int, Lang, str]]] = defaultdict(list)
    for recipient_id, chat_id, locale, name in chats.tuples():
        lang: Lang = locale if locale in LANGS else "ru"
        targets[recipient_id].append((chat_id, lang, name))
    await session.commit()

    batches: dict[int, list[tuple[Outgoing, Lang, str]]] = defaultdict(list)
    for message in messages:
        for chat_id, lang, name in targets[message.recipient_id]:
            batches[chat_id].append((message, lang, name))
    limit = asyncio.Semaphore(MAX_CONCURRENT_SENDS)

    async def send_chat(chat_id: int, batch: list[tuple[Outgoing, Lang, str]]) -> list[uuid.UUID | None]:
        sent = []
        # Порядок сообщений в одном чате сохраняется.
        for message, lang, name in batch:
            try:
                body = render(
                    lang, message.template, name=name, params=message.params, delayed=message.delayed
                )
                async with limit:
                    await sender.send_message(chat_id, body)
            except Exception:  # сбой одного чата не должен остановить остальные
                logger.warning("TELEGRAM_SEND_FAILED template=%s", message.template)
                continue
            sent.append(message.alert_id)
            if message.location is not None:
                try:
                    async with limit:
                        await sender.send_location(chat_id, *message.location)
                except Exception:  # текст уже доставлен, точка — дополнение к нему
                    logger.warning("TELEGRAM_LOCATION_FAILED template=%s", message.template)
        return sent

    sent = await asyncio.gather(*(send_chat(chat_id, batch) for chat_id, batch in batches.items()))
    alerts = {alert_id for batch in sent for alert_id in batch if alert_id is not None}
    if alerts:
        await session.execute(
            update(Alert).where(Alert.id.in_(alerts)).values(telegram_sent_at=datetime.now(UTC))
        )
        await session.commit()
    return sum(len(batch) for batch in sent)
