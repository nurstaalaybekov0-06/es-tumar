"""Индекс и БД: наблюдения из результатов, сохранение снимков и норм (ТЗ 8.6.3–8.6.4, 9)."""

from __future__ import annotations

import math
import uuid
from datetime import UTC, date, datetime, time
from zoneinfo import ZoneInfo

from sqlalchemy import delete, false, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Baseline as BaselineRow
from app.models import CareRecipient, ClockTest, ElderSession, GameResult, IndexSnapshot
from app.services.index.baseline import Observation
from app.services.index.compute import Snapshot, compute_snapshot


def _log(value: object) -> float | None:
    return math.log(float(value)) if isinstance(value, int | float) and value > 0 else None


def _num(value: object) -> float | None:
    return float(value) if isinstance(value, int | float) and not isinstance(value, bool) else None


# Метрика индекса ← игра (ТЗ 8.6.2): (ключ, функция значения из metrics).
def _seq(m: dict) -> tuple[tuple[str, float | None], ...]:
    return (("seq_span", _num(m.get("span"))), ("seq_rt_log", _log(m.get("mean_inter_tap_ms"))))


def _pairs(m: dict) -> tuple[tuple[str, float | None], ...]:
    return (
        ("pairs_efficiency", _num(m.get("efficiency"))),
        ("pairs_duration_log", _log(m.get("duration_ms"))),
    )


GAME_METRICS = {
    "sequence": _seq,
    "pairs": _pairs,
    "trail": lambda m: (("trail_duration_log", _log(m.get("duration_ms"))),),
    "recall": lambda m: (("recall_hits", _num(m.get("hits"))),),
    "orientation": lambda m: (("orientation_score", _num(m.get("score"))),),
}


def _not_excluded():
    """Результат без сессии или из сессии, не исключённой из нормы (ТЗ 8.6.2)."""
    return or_(ElderSession.id.is_(None), ElderSession.excluded_from_index.is_(false()))


async def load_observations(session: AsyncSession, recipient: CareRecipient) -> dict[str, list[Observation]]:
    """Наблюдения по метрикам: только первые попытки дня, без исключённых сессий и данных до сброса нормы."""
    tz = ZoneInfo(recipient.timezone)
    since = recipient.baseline_reset_at
    out: dict[str, list[Observation]] = {}

    games = (
        select(GameResult)
        .outerjoin(ElderSession, ElderSession.id == GameResult.session_id)
        .where(
            GameResult.recipient_id == recipient.id, GameResult.counts_for_index.is_(True), _not_excluded()
        )
    )
    if since is not None:
        games = games.where(GameResult.started_at >= since)
    for row in await session.scalars(games):
        extract = GAME_METRICS.get(row.game)
        for key, value in extract(row.metrics) if extract else ():
            if value is not None:
                out.setdefault(key, []).append(Observation(row.local_day, value))

    clocks = (
        select(ClockTest)
        .outerjoin(ElderSession, ElderSession.id == ClockTest.session_id)
        .where(ClockTest.recipient_id == recipient.id, _not_excluded())
    )
    if since is not None:
        clocks = clocks.where(ClockTest.created_at >= since)
    for row in await session.scalars(clocks):
        day = row.created_at.astimezone(tz).date()
        out.setdefault("clock_total", []).append(Observation(day, float(row.total)))
        time_log = _log((row.process or {}).get("total_time_s"))
        if time_log is not None:
            out.setdefault("clock_time_log", []).append(Observation(day, time_log))
    return out


async def save_snapshot(session: AsyncSession, recipient_id: uuid.UUID, snap: Snapshot) -> None:
    values = {
        "recipient_id": recipient_id,
        "day": snap.day,
        "value": snap.value,
        "domains": snap.domains,
        "metrics_used": snap.metrics_used,
        "baseline_ready": snap.baseline_ready,
    }
    stmt = insert(IndexSnapshot).values(**values)
    await session.execute(
        stmt.on_conflict_do_update(
            index_elements=[IndexSnapshot.recipient_id, IndexSnapshot.day],
            set_={k: stmt.excluded[k] for k in ("value", "domains", "metrics_used", "baseline_ready")},
        )
    )
    for key, b in snap.baselines.items():
        frozen_at = datetime.combine(b.frozen_on, time.min, tzinfo=UTC) if b.frozen_on else None
        row = {"mean": b.mean, "sd": b.sd, "n": b.n, "status": b.status, "frozen_at": frozen_at}
        bstmt = insert(BaselineRow).values(recipient_id=recipient_id, metric_key=key, **row)
        await session.execute(
            bstmt.on_conflict_do_update(
                index_elements=[BaselineRow.recipient_id, BaselineRow.metric_key], set_=row
            )
        )


async def recompute_day(session: AsyncSession, recipient_id: uuid.UUID, day: date) -> Snapshot | None:
    """Пересчитать снимок за день и сохранить (после нового результата, исключения сессии, сброса нормы)."""
    recipient = await session.get(CareRecipient, recipient_id)
    if recipient is None:
        return None
    snap = compute_snapshot(day, await load_observations(session, recipient))
    await save_snapshot(session, recipient_id, snap)
    return snap


def today_for(recipient: CareRecipient, now: datetime) -> date:
    return now.astimezone(ZoneInfo(recipient.timezone)).date()


async def reset_baseline(session: AsyncSession, recipient: CareRecipient, now: datetime) -> None:
    recipient.baseline_reset_at = now
    await session.execute(delete(BaselineRow).where(BaselineRow.recipient_id == recipient.id))
