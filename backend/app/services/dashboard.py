"""Оценка числа оставшихся ежедневных занятий для кабинета семьи (ТЗ 8.6.3)."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable
from datetime import date, timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import CareRecipient, ElderSession, GameResult
from app.services.index import registry as reg
from app.services.index.store import GAME_METRICS
from app.services.sessions import DAILY_GAMES


def _remaining(days: set[date], today: date) -> int | None:
    if not days:
        return reg.DAILY_WARMUP_DAYS + reg.DAILY_MIN_OBS
    first = min(days)
    warmup_end = first + timedelta(days=reg.DAILY_WARMUP_DAYS)
    deadline = first + timedelta(days=reg.DAILY_MAX_WINDOW_DAYS)
    deficit = reg.DAILY_MIN_OBS - sum(warmup_end <= day < deadline for day in days)
    if deficit <= 0:
        return 0
    next_day = today + timedelta(days=today in days)
    first_usable = max(next_day, warmup_end)
    if first_usable + timedelta(days=deficit) > deadline:
        return None
    return (first_usable - next_day).days + deficit


def remaining_daily_sessions(rows: Iterable[tuple[str, date, dict]], today: date) -> int | None:
    """Занятие предполагает по одной попытке каждой ежедневной игры."""
    observed: dict[str, set[date]] = defaultdict(set)
    for game, day, metrics in rows:
        for key, value in GAME_METRICS[game](metrics):
            if value is not None:
                observed[key].add(day)

    by_domain: dict[reg.Domain, int] = {}
    for key, metric in reg.REGISTRY.items():
        if metric.norm == "daily" and (remaining := _remaining(observed[key], today)) is not None:
            by_domain[metric.domain] = min(by_domain.get(metric.domain, remaining), remaining)
    if len(by_domain) < reg.MIN_DOMAINS:
        return None
    return sorted(by_domain.values())[reg.MIN_DOMAINS - 1]


async def sessions_to_baseline(session: AsyncSession, recipient: CareRecipient, today: date) -> int | None:
    games = (
        select(
            GameResult.game,
            GameResult.local_day,
            GameResult.metrics,
            func.min(GameResult.local_day).over(partition_by=GameResult.game).label("first_day"),
        )
        .outerjoin(ElderSession, ElderSession.id == GameResult.session_id)
        .where(
            GameResult.recipient_id == recipient.id,
            GameResult.game.in_(DAILY_GAMES),
            GameResult.local_day <= today,
            GameResult.counts_for_index.is_(True),
            ElderSession.excluded_from_index.is_not(True),
        )
    )
    if recipient.baseline_reset_at is not None:
        games = games.where(GameResult.started_at >= recipient.baseline_reset_at)
    eligible = games.subquery()
    rows = await session.execute(
        select(eligible.c.game, eligible.c.local_day, eligible.c.metrics).where(
            eligible.c.local_day < eligible.c.first_day + reg.DAILY_MAX_WINDOW_DAYS
        )
    )
    return remaining_daily_sessions(rows.tuples(), today)
