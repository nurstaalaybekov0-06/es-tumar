"""Отправка уведомлений кругу заботы в Telegram (ТЗ 8.8).

Сервис заменяется в тестах (`app.state.telegram`). `TELEGRAM_MODE=off` пишет сообщения в лог (ТЗ 8.8.1).
Настоящая отправка через Bot API, привязка и команды — задача 4.3; до неё любой режим пишет в лог.
"""

from __future__ import annotations

import logging
import uuid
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


class TelegramSender(Protocol):
    async def send_message(self, chat_id: int, text: str) -> None: ...


class LogTelegramSender:
    """`TELEGRAM_MODE=off`: сообщение пишется в лог вместо отправки."""

    async def send_message(self, chat_id: int, text: str) -> None:
        logger.info("TELEGRAM_OFF chat_id=%s text=%s", chat_id, text)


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
    sent_total = 0
    for message in messages:
        recipient = await session.get(CareRecipient, message.recipient_id)
        if recipient is None:
            continue
        chats = await session.execute(
            select(TelegramLink.chat_id, Profile.locale)
            .join(CareCircleMember, CareCircleMember.user_id == TelegramLink.user_id)
            .outerjoin(Profile, Profile.id == TelegramLink.user_id)
            .where(CareCircleMember.recipient_id == message.recipient_id)
            .order_by(TelegramLink.chat_id)
        )
        sent = 0
        for chat_id, locale in chats.tuples():
            lang: Lang = locale if locale in LANGS else "ru"
            text = render(lang, message.template, name=recipient.display_name, params=message.params)
            try:
                await sender.send_message(chat_id, text)
            except Exception:  # сбой одного чата не должен остановить остальные
                logger.warning(
                    "TELEGRAM_SEND_FAILED recipient_id=%s template=%s", message.recipient_id, message.template
                )
                continue
            sent += 1
        if sent and message.alert_id is not None:
            await session.execute(
                update(Alert).where(Alert.id == message.alert_id).values(telegram_sent_at=datetime.now(UTC))
            )
        sent_total += sent
    await session.commit()
    return sent_total
