"""Отправка уведомлений кругу заботы в Telegram (ТЗ 8.8).

Сервис заменяется в тестах (`app.state.telegram`). `TELEGRAM_MODE=off` пишет сообщения в лог (ТЗ 8.8.1).
Настоящая отправка через Bot API, привязка и команды — задача 4.3; до неё любой режим пишет в лог.
"""

from __future__ import annotations

import asyncio
import logging
import uuid
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Protocol

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.i18n.findings import LANGS, Lang
from app.i18n.telegram import render
from app.models import Alert, CareCircleMember, CareRecipient, Profile, TelegramLink

logger = logging.getLogger(__name__)
MAX_CONCURRENT_SENDS = 10  # ТЗ 8.7.3


class TelegramSender(Protocol):
    async def send_message(self, chat_id: int, text: str) -> None: ...


class LogTelegramSender:
    """`TELEGRAM_MODE=off`: сообщение пишется в лог вместо отправки."""

    async def send_message(self, chat_id: int, text: str) -> None:
        logger.info("TELEGRAM_OFF %s", text)


def create_sender(settings: Settings) -> TelegramSender:
    if settings.TELEGRAM_MODE != "off":
        logger.warning("TELEGRAM_SENDER_NOT_IMPLEMENTED mode=%s, logging instead", settings.TELEGRAM_MODE)
    return LogTelegramSender()


@dataclass(frozen=True)
class Outgoing:
    """Сообщение кругу заботы: шаблон из `app/i18n/telegram.py`.

    Если указана тревога, после отправки у неё ставится `telegram_sent_at`.
    """

    recipient_id: uuid.UUID
    template: str
    params: dict = field(default_factory=dict)
    alert_id: uuid.UUID | None = None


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
        .where(CareCircleMember.recipient_id.in_({m.recipient_id for m in messages}))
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
                body = render(lang, message.template, name=name, params=message.params)
                async with limit:
                    await sender.send_message(chat_id, body)
            except Exception:  # сбой одного чата не должен остановить остальные
                logger.warning("TELEGRAM_SEND_FAILED template=%s", message.template)
                continue
            sent.append(message.alert_id)
        return sent

    sent = await asyncio.gather(*(send_chat(chat_id, batch) for chat_id, batch in batches.items()))
    alerts = {alert_id for batch in sent for alert_id in batch if alert_id is not None}
    if alerts:
        await session.execute(
            update(Alert).where(Alert.id.in_(alerts)).values(telegram_sent_at=datetime.now(UTC))
        )
        await session.commit()
    return sum(len(batch) for batch in sent)
