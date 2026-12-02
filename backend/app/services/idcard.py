"""Карточка «Если я потерялся» (ТЗ 8.17): выпуск, отзыв, страница нашедшего, «Сообщить родным».

Функции не коммитят и ничего не отправляют: вызывающий коммитит и передаёт сообщения в `telegram.deliver`.
Константы — Приложение Б ТЗ.
"""

from __future__ import annotations

import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Alert, CareRecipient, IdCard, IdCardScan, Relative
from app.services.signal_store import refresh_signals
from app.services.telegram import Outgoing

# --- пороги (ТЗ 8.17.2, 12) ------------------------------------------------------------------------
TOKEN_BYTES = 16  # secrets.token_urlsafe(16): токен напечатан на карточке, хранится в открытом виде
MAX_TOKEN_LENGTH = 64  # длиннее не бывает — такой запрос даже не ищем в БД
FOUND_VIEW_LIMIT = "60/hour"  # GET страницы нашедшего с одного IP
FOUND_NOTIFY_IP_LIMIT = "5/hour"  # «Сообщить родным» с одного IP
FOUND_NOTIFY_CARD_PER_DAY = 20  # «Сообщить родным» на одну карточку за сутки
FOUND_NOTIFY_CARD_WINDOW = timedelta(days=1)
FINDER_DATA_KEEP = timedelta(days=30)  # телефон и сообщение нашедшего
SCAN_HISTORY_LIMIT = 100  # история сканирований в кабинете
MAX_CARD_PHONES = 2
MAX_SHOWN_NAME = 40
MAX_FINDER_MESSAGE = 300  # как check в id_card_scans


def new_token() -> str:
    return secrets.token_urlsafe(TOKEN_BYTES)


def found_url(frontend_url: str, token: str) -> str:
    return f"{frontend_url.rstrip('/')}/found/{token}"


async def active_card(session: AsyncSession, recipient_id: uuid.UUID) -> IdCard | None:
    return await session.scalar(
        select(IdCard)
        .where(IdCard.recipient_id == recipient_id, IdCard.revoked_at.is_(None))
        .order_by(IdCard.created_at.desc(), IdCard.id)
        .limit(1)
    )


async def card_by_token(session: AsyncSession, token: str, *, lock: bool = False) -> IdCard | None:
    """Действующая карточка по токену; отозванная — как несуществующая (страница «недействительна»)."""
    if not token or len(token) > MAX_TOKEN_LENGTH:
        return None
    query = select(IdCard).where(IdCard.token == token, IdCard.revoked_at.is_(None))
    if lock:
        query = query.with_for_update()
    return await session.scalar(query)


async def phone_relatives(
    session: AsyncSession, recipient_id: uuid.UUID, ids: list[uuid.UUID]
) -> list[Relative]:
    """Выбранные родные этого близкого с телефоном — в порядке выбора семьи."""
    if not ids:
        return []
    rows = await session.scalars(
        select(Relative).where(
            Relative.recipient_id == recipient_id, Relative.id.in_(ids), Relative.phone.is_not(None)
        )
    )
    by_id = {relative.id: relative for relative in rows if (relative.phone or "").strip()}
    return [by_id[i] for i in ids if i in by_id]


async def issue_card(
    session: AsyncSession,
    recipient_id: uuid.UUID,
    *,
    shown_name: str,
    phone_relative_ids: list[uuid.UUID],
    show_memory_line: bool,
    show_address: bool,
    created_by: uuid.UUID,
    now: datetime,
) -> IdCard:
    """Новая карточка; действующие карточки близкого отзываются. Вызывать под блокировкой близкого."""
    await session.execute(
        update(IdCard)
        .where(IdCard.recipient_id == recipient_id, IdCard.revoked_at.is_(None))
        .values(revoked_at=now)
        .execution_options(synchronize_session=False)
    )
    card = IdCard(
        id=uuid.uuid4(),
        recipient_id=recipient_id,
        token=new_token(),
        shown_name=shown_name,
        phone_relative_ids=phone_relative_ids,
        show_memory_line=show_memory_line,
        show_address=show_address,
        created_by=created_by,
        created_at=now,
    )
    session.add(card)
    return card


async def scan_history(session: AsyncSession, recipient_id: uuid.UUID) -> list[IdCardScan]:
    rows = await session.scalars(
        select(IdCardScan)
        .join(IdCard, IdCard.id == IdCardScan.card_id)
        .where(IdCard.recipient_id == recipient_id)
        .order_by(IdCardScan.created_at.desc(), IdCardScan.id.desc())
        .limit(SCAN_HISTORY_LIMIT)
    )
    return list(rows)


def log_view(session: AsyncSession, card: IdCard, now: datetime) -> None:
    """Открытие страницы: только запись в истории, без Telegram (ТЗ 8.17.2). TODO(QUESTION-18)."""
    session.add(IdCardScan(card_id=card.id, kind="view", created_at=now))
    card.last_scanned_at = now


async def notify_quota_left(session: AsyncSession, card: IdCard, now: datetime) -> bool:
    used = await session.scalar(
        select(func.count())
        .select_from(IdCardScan)
        .where(
            IdCardScan.card_id == card.id,
            IdCardScan.kind == "notify",
            IdCardScan.created_at > now - FOUND_NOTIFY_CARD_WINDOW,
        )
    )
    return (used or 0) < FOUND_NOTIFY_CARD_PER_DAY


@dataclass(frozen=True)
class FinderReport:
    lat: float | None
    lng: float | None
    accuracy_m: float | None
    finder_phone: str | None
    message: str | None


async def raise_lost_found(
    session: AsyncSession, recipient: CareRecipient, card: IdCard, report: FinderReport, now: datetime
) -> tuple[Alert, list[Outgoing]]:
    """«Сообщить родным»: тревога `lost_found` (critical), Telegram кругу и точка, если есть (ТЗ 8.17.2).

    TODO(QUESTION-17): точка нашедшего не пишется в трек близкого.

    Точка нашедшего не пишется в трек близкого: её прислал посторонний. Телефон и сообщение нашедшего
    лежат только в `id_card_scans` (30 дней) и в тексте Telegram, не в тревоге.
    """
    scan = IdCardScan(
        card_id=card.id,
        kind="notify",
        lat=report.lat,
        lng=report.lng,
        accuracy_m=report.accuracy_m,
        finder_phone=report.finder_phone,
        message=report.message,
        created_at=now,
    )
    session.add(scan)
    card.last_scanned_at = now
    alert = Alert(
        id=uuid.uuid4(),
        recipient_id=recipient.id,
        kind="lost_found",
        severity="critical",
        created_at=now,
        payload={
            "card_id": str(card.id),
            "lat": report.lat,
            "lng": report.lng,
            "accuracy": report.accuracy_m,
        },
    )
    session.add(alert)
    params: dict = {"time": now.astimezone(ZoneInfo(recipient.timezone)).strftime("%H:%M")}
    if report.finder_phone:
        params["finder_phone"] = report.finder_phone
    if report.message:
        params["message"] = report.message
    location = None
    if report.lat is not None and report.lng is not None:
        params.update(lat=report.lat, lng=report.lng)
        if report.accuracy_m is not None:
            params["acc"] = round(report.accuracy_m)
        location = (report.lat, report.lng, report.accuracy_m)
    message = Outgoing(
        recipient.id,
        "lost_found" if location else "lost_found_no_coords",
        params,
        alert.id,
        location=location,
    )
    # `lost_found` — сильный сигнал быта (ТЗ 8.24.2).
    await session.flush()
    return alert, [message, *await refresh_signals(session, recipient.id, now)]


async def forget_finders(session: AsyncSession, now: datetime) -> int:
    """Уборка тика: телефон и сообщение нашедшего хранятся 30 дней (ТЗ 12)."""
    result = await session.execute(
        update(IdCardScan)
        .where(
            IdCardScan.created_at < now - FINDER_DATA_KEEP,
            (IdCardScan.finder_phone.is_not(None)) | (IdCardScan.message.is_not(None)),
        )
        .values(finder_phone=None, message=None)
        .execution_options(synchronize_session=False)
    )
    return result.rowcount or 0  # type: ignore[attr-defined]
