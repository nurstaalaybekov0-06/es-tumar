"""Правила сессий и результатов (ТЗ 8.4–8.5, 8.16, 8.22, 8.24.4).

Текущее время и день передаются аргументами.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
from zoneinfo import ZoneInfo

from sqlalchemy import exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import CareRecipient, ClockTest, ElderSession, GameResult
from app.services.index.store import recompute_day

CHECK_INTERVAL_DAYS = 28  # ТЗ 8.5
DAILY_GAMES = ("sequence", "pairs", "trail")  # ТЗ 8.4, ежедневное занятие


async def next_check_in_days(session: AsyncSession, recipient: CareRecipient, now: datetime) -> int | None:
    if recipient.support_level == "supervised":
        return None
    if recipient.test_requested_at is not None:
        return 0
    last = await session.scalar(
        select(func.max(ElderSession.finished_at)).where(
            ElderSession.recipient_id == recipient.id,
            ElderSession.kind == "screening",
            ElderSession.finished_at <= now,
        )
    )
    return max(0, CHECK_INTERVAL_DAYS - (now - last).days) if last is not None else 0


async def practiced_today(session: AsyncSession, recipient: CareRecipient, now: datetime) -> bool:
    """Была ли сегодня (по местному дню подопечного) хоть одна ежедневная игра — метка «сегодня» (ТЗ 5.2)."""
    return bool(
        await session.scalar(
            select(
                exists().where(
                    GameResult.recipient_id == recipient.id,
                    GameResult.game.in_(DAILY_GAMES),
                    GameResult.local_day == local_day(now, recipient.timezone),
                )
            )
        )
    )


SCREENING_GAMES = ("orientation", "recall")
SCREENING_REQUIRED_STEPS = ("wellbeing", "memorize", *SCREENING_GAMES)


async def screening_complete(session: AsyncSession, row: ElderSession, steps: dict[str, str]) -> bool:
    """Закрываем проверку после обязательных шагов с сохранёнными результатами (ТЗ 8.5)."""
    if any(steps.get(step) != "done" for step in SCREENING_REQUIRED_STEPS):
        return False
    # QUESTION-14: отсутствие модели часов допустимо.
    if steps.get("clock") not in ("done", "skipped"):
        return False
    games = await session.scalars(
        select(GameResult.game)
        .where(GameResult.session_id == row.id, GameResult.game.in_(SCREENING_GAMES))
        .distinct()
    )
    if set(games) != set(SCREENING_GAMES):
        return False
    if steps["clock"] == "done":
        return bool(await session.scalar(select(exists().where(ClockTest.session_id == row.id))))
    return True


async def screenings_done(session: AsyncSession, recipient: CareRecipient) -> int:
    """Число завершённых ежемесячных проверок — по нему чередуются наборы «Запомни картинки» (ТЗ 8.2)."""
    count = await session.scalar(
        select(func.count()).where(
            ElderSession.recipient_id == recipient.id,
            ElderSession.kind == "screening",
            ElderSession.finished_at.is_not(None),
        )
    )
    return int(count or 0)


@dataclass(frozen=True)
class SessionDecision:
    allowed: bool
    code: str | None = None
    excluded: bool = False
    reason: str | None = None


def local_day(moment: datetime, timezone: str) -> date:
    """День в часовом поясе подопечного."""
    return moment.astimezone(ZoneInfo(timezone)).date()


def session_block_code(kind: str, support_level: str, assisted: bool) -> str | None:
    if support_level == "supervised":
        return "SESSIONS_DISABLED"
    if kind == "screening" and support_level == "supported" and not assisted:
        return "ASSISTANCE_REQUIRED"
    return None


def decide_session(
    *,
    kind: str,
    support_level: str,
    assisted: bool,
    feeling: str | None,
    acute_window_until: date | None,
    today: date,
) -> SessionDecision:
    """Можно ли начать сессию и исключать ли её из нормы.

    - «Под присмотром» — сессии и тесты недоступны (ТЗ 8.16.2);
    - «С поддержкой» — ежемесячная проверка только вместе с родственником (`assisted`, ТЗ 8.5);
    - самочувствие «Плохо» → исключить из нормы, причина `unwell` (ТЗ 8.22);
    - окно острого состояния → исключить, причина `acute` (ТЗ 8.24.4).
    """
    if code := session_block_code(kind, support_level, assisted):
        return SessionDecision(False, code)
    if acute_window_until is not None and today <= acute_window_until:
        return SessionDecision(True, excluded=True, reason="acute")
    if feeling == "bad":
        return SessionDecision(True, excluded=True, reason="unwell")
    return SessionDecision(True)


async def refresh_index(
    session: AsyncSession, recipient: CareRecipient, days: set[date], now: datetime
) -> None:
    """Обновить снимки в той же транзакции, закончив расчётом актуальной нормы."""
    await session.flush()
    today = local_day(now, recipient.timezone)
    await recompute_day(session, recipient.id, today, days)
