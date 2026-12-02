"""Бот «Эс»: привязка по ссылке и команды (ТЗ 8.8.2–8.8.3).

Одна точка входа `handle_update` для вебхука и long polling. Текст сообщений и токены не логируются.
"""

from __future__ import annotations

import asyncio
import logging
import re
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.api.family.dashboard import load_index, load_medication
from app.i18n.findings import LANGS, Lang
from app.i18n.telegram import bot_text
from app.models import CareCircleMember, CareRecipient, LocationPing, Profile, TelegramLink, TelegramLinkToken
from app.security import hash_token
from app.services.telegram import BotApi, TelegramApiError, TelegramSender

logger = logging.getLogger(__name__)

LINK_TOKEN_BYTES = 16  # `start` в deep link — не больше 64 символов A-Za-z0-9_- (ТЗ 4.1)
LINK_TOKEN_TTL = timedelta(minutes=15)  # ТЗ 8.8.2
STATUS_INDEX_DAYS = 30  # окно для последнего значения индекса в `/status`
POLL_RETRY_MIN_S = 2
POLL_RETRY_MAX_S = 60
_TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_COMMAND_RE = re.compile(r"^/([A-Za-z0-9_]+)(?:@\w+)?(?:\s+(.*))?$", re.DOTALL)


@dataclass(frozen=True)
class Incoming:
    chat_id: int
    text: str
    private: bool
    username: str | None
    language: str | None


def parse_update(update: dict) -> Incoming | None:
    """Текстовое сообщение из `Update`; всё остальное игнорируется."""
    message = update.get("message")
    if not isinstance(message, dict):
        return None
    chat = message.get("chat")
    text = message.get("text")
    if not isinstance(chat, dict) or not isinstance(chat.get("id"), int) or not isinstance(text, str):
        return None
    sender = message.get("from") if isinstance(message.get("from"), dict) else {}
    username = sender.get("username")
    language = sender.get("language_code")
    return Incoming(
        chat_id=chat["id"],
        text=text.strip(),
        private=chat.get("type") == "private",
        username=username if isinstance(username, str) else None,
        language=language if isinstance(language, str) else None,
    )


def parse_command(text: str) -> tuple[str, str] | None:
    """`/start@EsBot abc` → `("start", "abc")`; не команда → `None`."""
    match = _COMMAND_RE.match(text)
    if match is None:
        return None
    return match.group(1).lower(), (match.group(2) or "").strip()


def guess_lang(language_code: str | None) -> Lang:
    return "ky" if (language_code or "").lower().startswith("ky") else "ru"


def ago(lang: Lang, delta: timedelta) -> str:
    """«N мин назад» для `/status` и `/where`."""
    minutes = int(delta.total_seconds() // 60)
    if minutes < 1:
        return bot_text(lang, "ago_now")
    if minutes < 60:
        return bot_text(lang, "ago_min", n=minutes)
    hours = minutes // 60
    if hours < 48:
        return bot_text(lang, "ago_hours", n=hours)
    return bot_text(lang, "ago_days", n=hours // 24)


def _lang(locale: str | None, fallback: Lang) -> Lang:
    return locale if locale in LANGS else fallback  # type: ignore[return-value]


@dataclass(frozen=True)
class _Chat:
    message: Incoming
    link: TelegramLink | None
    lang: Lang


async def handle_update(
    session: AsyncSession, sender: TelegramSender, update: dict, *, now: datetime, frontend_url: str
) -> None:
    """Обработать одно обновление. Ответы отправляются после коммита изменений в БД."""
    message = parse_update(update)
    if message is None:
        return
    command = parse_command(message.text)
    if command is None and not message.private:
        return  # в группах бот отвечает только на команды
    link = await session.scalar(select(TelegramLink).where(TelegramLink.chat_id == message.chat_id))
    locale = None
    if link is not None:
        locale = await session.scalar(select(Profile.locale).where(Profile.id == link.user_id))
    chat = _Chat(message, link, _lang(locale, guess_lang(message.language)))
    cabinet = f"{frontend_url.rstrip('/')}/family"
    name, arg = command or ("help", "")

    if name == "start":
        if arg:
            text = await _link(session, chat, arg, now, f"{cabinet}/account")
        else:
            text = bot_text(chat.lang, "already_linked" if link else "start", url=f"{cabinet}/account")
    elif name == "stop":
        if link is None:
            text = bot_text(chat.lang, "not_linked", url=f"{cabinet}/account")
        else:
            await session.execute(delete(TelegramLink).where(TelegramLink.chat_id == message.chat_id))
            await session.commit()
            text = bot_text(chat.lang, "stopped")
    elif name in ("status", "where", "report"):
        if link is None:
            text = bot_text(chat.lang, "not_linked", url=f"{cabinet}/account")
        elif name == "report":
            # TODO(6.1): PDF за 90 дней через `sendDocument`, при нескольких подопечных — inline-кнопки.
            text = bot_text(chat.lang, "report_soon", url=cabinet)
        else:
            recipients = await _recipients(session, link.user_id)
            if not recipients:
                text = bot_text(chat.lang, "no_recipients", url=cabinet)
            elif name == "status":
                text = "\n\n".join([await _status(session, r, chat.lang, now) for r in recipients])
            else:
                await _where(session, sender, chat, recipients, now)
                return
    else:
        text = bot_text(chat.lang, "help")
    await session.commit()
    await sender.send_message(message.chat_id, text)


async def _link(session: AsyncSession, chat: _Chat, token: str, now: datetime, account_url: str) -> str:
    """`/start <token>`: привязать чат к пользователю кабинета (ТЗ 8.8.2)."""
    invalid = bot_text(chat.lang, "link_invalid", url=account_url)
    if not _TOKEN_RE.match(token):
        return invalid
    row = await session.scalar(
        select(TelegramLinkToken).where(TelegramLinkToken.token_hash == hash_token(token)).with_for_update()
    )
    if row is None or row.expires_at <= now:
        return invalid
    user_id = row.user_id
    locale = await session.scalar(select(Profile.locale).where(Profile.id == user_id))
    lang = _lang(locale, chat.lang)
    if row.used_at is not None:
        # Telegram может доставить `/start` повторно — тот же чат получает тот же ответ.
        same = chat.link is not None and chat.link.user_id == user_id
        return bot_text(lang, "linked") if same else invalid
    row.used_at = now
    # Один чат — один пользователь, один пользователь — один чат (ТЗ 9, `telegram_links`).
    await session.execute(
        delete(TelegramLink).where(
            or_(TelegramLink.user_id == user_id, TelegramLink.chat_id == chat.message.chat_id)
        )
    )
    session.add(TelegramLink(user_id=user_id, chat_id=chat.message.chat_id, username=chat.message.username))
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()  # параллельная привязка того же чата
        return bot_text(chat.lang, "error")
    return bot_text(lang, "linked")


async def _recipients(session: AsyncSession, user_id: uuid.UUID) -> list[CareRecipient]:
    return list(
        await session.scalars(
            select(CareRecipient)
            .join(CareCircleMember, CareCircleMember.recipient_id == CareRecipient.id)
            .where(CareCircleMember.user_id == user_id)
            .order_by(CareRecipient.display_name, CareRecipient.id)
        )
    )


async def _status(session: AsyncSession, recipient: CareRecipient, lang: Lang, now: datetime) -> str:
    """`/status`: приложение, лекарства сегодня, индекс и тренд (ТЗ 8.8.3)."""
    lines = [bot_text(lang, "status_name", name=recipient.display_name)]
    if recipient.last_seen_at is None:
        lines.append(bot_text(lang, "status_never"))
    else:
        lines.append(bot_text(lang, "status_seen", ago=ago(lang, now - recipient.last_seen_at)))

    medication = await load_medication(session, recipient, now)
    if medication.today:
        ok = sum(e.status == "confirmed" for e in medication.today)
        missed = sum(e.status == "missed" for e in medication.today)
        lines.append(bot_text(lang, "status_meds", ok=ok, missed=missed))
    else:
        lines.append(bot_text(lang, "status_meds_none"))

    index = await load_index(session, recipient, STATUS_INDEX_DAYS, now)
    if not index.calculated:
        lines.append(bot_text(lang, "status_index_off"))
    elif not index.baseline_ready:
        lines.append(bot_text(lang, "status_index_collecting"))
    elif index.value is None:
        lines.append(bot_text(lang, "status_index_none"))
    else:
        value = round(index.value)
        if index.trend is None:
            lines.append(bot_text(lang, "status_index", value=value))
        else:
            delta = round(index.trend)
            key = "trend_up" if delta > 0 else "trend_down" if delta < 0 else "trend_same"
            trend = bot_text(lang, key, delta=abs(delta))
            lines.append(bot_text(lang, "status_index_trend", value=value, trend=trend))
    return "\n".join(lines)


async def _where(
    session: AsyncSession, sender: TelegramSender, chat: _Chat, recipients: list[CareRecipient], now: datetime
) -> None:
    """`/where`: текст «обновлено N мин назад» и `sendLocation` последней точки (ТЗ 8.8.3)."""
    points = []
    for recipient in recipients:
        point = await session.scalar(
            select(LocationPing)
            .where(LocationPing.recipient_id == recipient.id)
            .order_by(LocationPing.created_at.desc(), LocationPing.id.desc())
            .limit(1)
        )
        points.append((recipient.display_name, point))
    await session.commit()
    lang = chat.lang
    for name, point in points:
        if point is None:
            await sender.send_message(chat.message.chat_id, bot_text(lang, "where_none", name=name))
            continue
        when = ago(lang, now - point.created_at)
        if point.accuracy_m is None:
            text = bot_text(lang, "where_point_no_acc", name=name, ago=when)
        else:
            text = bot_text(lang, "where_point", name=name, ago=when, acc=round(point.accuracy_m))
        await sender.send_message(chat.message.chat_id, text)
        await sender.send_location(chat.message.chat_id, point.lat, point.lng, point.accuracy_m)


async def process_update(
    sessionmaker: async_sessionmaker[AsyncSession],
    sender: TelegramSender,
    update: dict,
    *,
    now: datetime,
    frontend_url: str,
) -> None:
    """Обработать обновление в своей сессии; сбой не роняет вебхук и цикл polling."""
    try:
        async with sessionmaker() as session:
            await handle_update(session, sender, update, now=now, frontend_url=frontend_url)
    except Exception as exc:
        logger.warning("TELEGRAM_UPDATE_FAILED %s", type(exc).__name__)
        message = parse_update(update)
        if message is not None and (message.private or parse_command(message.text)):
            try:
                await sender.send_message(message.chat_id, bot_text(guess_lang(message.language), "error"))
            except Exception:
                logger.warning("TELEGRAM_ERROR_REPLY_FAILED")


async def run_polling(
    api: BotApi,
    sessionmaker: async_sessionmaker[AsyncSession],
    sender: TelegramSender,
    *,
    frontend_url: str,
) -> None:
    """`TELEGRAM_MODE=polling`: `deleteWebhook`, затем `getUpdates` с long polling (ТЗ 8.8.1)."""
    webhook_deleted = False
    offset: int | None = None
    delay = POLL_RETRY_MIN_S
    while True:
        try:
            if not webhook_deleted:
                await api.delete_webhook()
                webhook_deleted = True
            updates = await api.get_updates(offset)
        except TelegramApiError as exc:
            logger.warning("TELEGRAM_POLL_FAILED %s", exc)
            await asyncio.sleep(max(delay, exc.retry_after or 0))
            delay = min(delay * 2, POLL_RETRY_MAX_S)
            continue
        delay = POLL_RETRY_MIN_S
        for update in updates:
            update_id = update.get("update_id")
            if isinstance(update_id, int):
                offset = update_id + 1
            await process_update(
                sessionmaker, sender, update, now=datetime.now(UTC), frontend_url=frontend_url
            )
