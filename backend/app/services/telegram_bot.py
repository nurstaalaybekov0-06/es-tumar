"""Бот «Эс»: привязка по ссылке и команды (ТЗ 8.8.2–8.8.3).

Одна точка входа `handle_update` для вебхука и long polling. Текст сообщений и токены не логируются.
"""

from __future__ import annotations

import asyncio
import logging
import re
import uuid
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from math import floor

from sqlalchemy import delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.api.family.dashboard import DEFAULT_INDEX_DAYS, load_index, load_medication
from app.i18n.findings import LANGS, Lang
from app.i18n.telegram import bot_text
from app.models import CareCircleMember, CareRecipient, LocationPing, Profile, TelegramLink, TelegramLinkToken
from app.security import hash_token
from app.services.telegram import MAX_MESSAGE_LENGTH, BotApi, TelegramApiError, TelegramSender

logger = logging.getLogger(__name__)

LINK_TOKEN_BYTES = 16  # `start` в deep link — не больше 64 символов A-Za-z0-9_- (ТЗ 4.1)
LINK_TOKEN_TTL = timedelta(minutes=15)  # ТЗ 8.8.2
TELEGRAM_LINK_LOCK_ID = 43  # отдельная транзакционная блокировка, не блокировка тика (42)
POLL_RETRY_MIN_S = 2
POLL_RETRY_MAX_S = 60
POLL_MIN_INTERVAL_S = 1
_TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_COMMAND_RE = re.compile(r"^/([A-Za-z0-9_]+)(?:@\w+)?(?:\s+(.*))?$", re.DOTALL)


@dataclass(frozen=True)
class Incoming:
    chat_id: int
    message_id: int
    text: str
    private: bool
    username: str | None
    language: str | None


def update_id(update: dict) -> int | None:
    value = update.get("update_id")
    return value if type(value) is int and 0 < value < 2**63 - 1 else None


def parse_update(update: dict) -> Incoming | None:
    """Текстовое сообщение из `Update`; всё остальное игнорируется."""
    message = update.get("message")
    if not isinstance(message, dict):
        return None
    chat = message.get("chat")
    text = message.get("text")
    message_id = message.get("message_id")
    if not isinstance(chat, dict) or not isinstance(text, str):
        return None
    chat_id = chat.get("id")
    if type(chat_id) is not int or not -(2**52) < chat_id < 2**52 or chat_id == 0:
        return None
    if type(message_id) is not int or not 0 < message_id < 2**63:
        return None
    sender = message.get("from") if isinstance(message.get("from"), dict) else {}
    username = sender.get("username")
    language = sender.get("language_code")
    return Incoming(
        chat_id=chat_id,
        message_id=message_id,
        text=text.strip(),
        private=chat_id > 0 and chat.get("type") == "private",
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


async def lock_link_changes(session: AsyncSession) -> None:
    """Сериализует выдачу, использование и отзыв ссылок во всех процессах приложения."""
    await session.execute(select(func.pg_advisory_xact_lock(TELEGRAM_LINK_LOCK_ID)))


async def discard_unused_tokens(session: AsyncSession, user_id: uuid.UUID) -> None:
    await session.execute(
        delete(TelegramLinkToken).where(
            TelegramLinkToken.user_id == user_id, TelegramLinkToken.used_at.is_(None)
        )
    )


async def unlink_user(session: AsyncSession, user_id: uuid.UUID) -> None:
    await session.execute(delete(TelegramLink).where(TelegramLink.user_id == user_id))
    await discard_unused_tokens(session, user_id)


async def handle_update(
    session: AsyncSession, sender: TelegramSender, update: dict, *, now: datetime, frontend_url: str
) -> None:
    """Обработать одно обновление. Ответы отправляются после коммита изменений в БД."""
    message = parse_update(update)
    if message is None:
        return
    command = parse_command(message.text)
    name, arg = command or ("help", "")
    if not message.private:
        if command is not None:
            key = "help" if name == "help" else "private_only"
            await sender.send_message(message.chat_id, bot_text(guess_lang(message.language), key))
        return

    if (name == "start" and arg) or name == "stop":
        # Читать текущую привязку надо после блокировки, в том числе при повторном /start.
        await lock_link_changes(session)
    link = await session.scalar(select(TelegramLink).where(TelegramLink.chat_id == message.chat_id))
    if link is not None and link.start_message_id is not None and message.message_id < link.start_message_id:
        return  # поздняя доставка сообщения, пришедшего до текущей привязки
    locale = None
    if link is not None:
        locale = await session.scalar(select(Profile.locale).where(Profile.id == link.user_id))
    chat = _Chat(message, link, _lang(locale, guess_lang(message.language)))
    cabinet = f"{frontend_url.rstrip('/')}/family"

    if name == "start":
        if arg:
            text = await _link(session, chat, arg, now, f"{cabinet}/account")
        else:
            text = bot_text(chat.lang, "already_linked" if link else "start", url=f"{cabinet}/account")
    elif name == "stop":
        if link is None:
            text = bot_text(chat.lang, "not_linked", url=f"{cabinet}/account")
        else:
            await unlink_user(session, link.user_id)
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
                blocks = [await _status(session, r, chat.lang, now) for r in recipients]
                await session.commit()
                for text in _status_messages(blocks):
                    await sender.send_message(message.chat_id, text)
                return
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
    if not _TOKEN_RE.fullmatch(token):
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
        # Тот же Telegram message получает подтверждение, пока эта привязка действует.
        replay = (
            chat.link is not None
            and chat.link.user_id == user_id
            and chat.link.start_message_id == chat.message.message_id
        )
        return bot_text(lang, "linked") if replay else invalid
    row.used_at = now
    # Один чат — один пользователь, один пользователь — один чат (ТЗ 9, `telegram_links`).
    await session.execute(
        delete(TelegramLink).where(
            or_(TelegramLink.user_id == user_id, TelegramLink.chat_id == chat.message.chat_id)
        )
    )
    session.add(
        TelegramLink(
            user_id=user_id,
            chat_id=chat.message.chat_id,
            username=chat.message.username,
            start_message_id=chat.message.message_id,
        )
    )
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

    index = await load_index(session, recipient, DEFAULT_INDEX_DAYS, now)
    if not index.calculated:
        lines.append(bot_text(lang, "status_index_off"))
    elif not index.baseline_ready or index.value is None:
        collecting = not index.baseline_ready and index.sessions_to_baseline != 0
        lines.append(bot_text(lang, "status_index_collecting" if collecting else "status_index_none"))
    else:
        value = floor(index.value + 0.5)  # то же округление, что в карточке кабинета
        if index.trend is None:
            lines.append(bot_text(lang, "status_index", value=value))
        else:
            delta = floor(index.trend + 0.5)
            key = "trend_up" if delta > 0 else "trend_down" if delta < 0 else "trend_same"
            trend = bot_text(lang, key, delta=abs(delta))
            lines.append(bot_text(lang, "status_index_trend", value=value, trend=trend))
    return "\n".join(lines)


def _status_messages(blocks: Iterable[str]) -> Iterator[str]:
    text = ""
    for block in blocks:
        if text and len(text) + 2 + len(block) > MAX_MESSAGE_LENGTH:
            yield text
            text = ""
        text = f"{text}\n\n{block}" if text else block
    if text:
        yield text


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
        if message is not None and message.private and not isinstance(exc, TelegramApiError):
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
    loop = asyncio.get_running_loop()
    while True:
        started = loop.time()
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
        batch = {uid: update for update in updates if (uid := update_id(update)) is not None}
        for uid in sorted(batch):
            if offset is not None and uid < offset:
                continue
            await process_update(
                sessionmaker, sender, batch[uid], now=datetime.now(UTC), frontend_url=frontend_url
            )
            offset = uid + 1
        elapsed = loop.time() - started
        if elapsed < POLL_MIN_INTERVAL_S:
            # Быстрые ответы (включая пустые) не должны замыкать цикл без пауз.
            await asyncio.sleep(POLL_MIN_INTERVAL_S - elapsed)
