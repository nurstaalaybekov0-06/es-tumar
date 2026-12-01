"""Индекс и БД: наблюдения из результатов, сохранение снимков и норм (ТЗ 8.6.3–8.6.4, 9)."""

from __future__ import annotations

import math
import uuid
from collections.abc import Iterable
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import and_, delete, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Alert, CareRecipient, ClockTest, ElderSession, GameResult, IndexSnapshot
from app.models import Baseline as BaselineRow
from app.services.index import rules
from app.services.index.baseline import Observation, baseline_for
from app.services.index.compute import Snapshot, compute_snapshot
from app.services.index.registry import REGISTRY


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


async def load_observations(session: AsyncSession, recipient: CareRecipient) -> dict[str, list[Observation]]:
    """Наблюдения по метрикам: только первые попытки дня, без исключённых сессий и данных до сброса нормы."""
    observations, _ = await _observation_history(session, recipient)
    return observations


async def _observation_history(
    session: AsyncSession, recipient: CareRecipient
) -> tuple[dict[str, list[Observation]], date | None]:
    tz = ZoneInfo(recipient.timezone)
    since = recipient.baseline_reset_at
    out: dict[str, list[Observation]] = {}
    excluded_days: set[date] = set()

    games = (
        select(GameResult, ElderSession.excluded_from_index)
        .outerjoin(ElderSession, ElderSession.id == GameResult.session_id)
        .where(GameResult.recipient_id == recipient.id, GameResult.counts_for_index.is_(True))
        .order_by(GameResult.local_day, GameResult.started_at, GameResult.id)
    )
    if since is not None:
        games = games.where(GameResult.started_at > since)
    for row, excluded in await session.execute(games):
        extract = GAME_METRICS.get(row.game)
        for key, value in extract(row.metrics) if extract else ():
            if value is None:
                continue
            if excluded:
                excluded_days.add(row.local_day)
            else:
                out.setdefault(key, []).append(Observation(row.local_day, value, row.id))

    clocks = (
        select(ClockTest, ElderSession.excluded_from_index)
        .outerjoin(ElderSession, ElderSession.id == ClockTest.session_id)
        .where(ClockTest.recipient_id == recipient.id)
        .order_by(ClockTest.created_at, ClockTest.id)
    )
    if since is not None:
        clocks = clocks.where(ClockTest.created_at > since)
    for row, excluded in await session.execute(clocks):
        day = row.created_at.astimezone(tz).date()
        if excluded:
            excluded_days.add(day)
            continue
        out.setdefault("clock_total", []).append(Observation(day, float(row.total), row.id))
        time_log = _log((row.process or {}).get("total_time_s"))
        if time_log is not None:
            out.setdefault("clock_time_log", []).append(Observation(day, time_log))
    return out, min(excluded_days, default=None)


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


async def save_baselines(session: AsyncSession, recipient: CareRecipient, snap: Snapshot) -> None:
    await session.execute(
        delete(BaselineRow).where(
            BaselineRow.recipient_id == recipient.id, BaselineRow.metric_key.not_in(snap.baselines)
        )
    )
    tz = ZoneInfo(recipient.timezone)
    for key, b in snap.baselines.items():
        frozen_at = datetime.combine(b.frozen_on, time.min, tzinfo=tz) if b.frozen_on else None
        row = {"mean": b.mean, "sd": b.sd, "n": b.n, "status": b.status, "frozen_at": frozen_at}
        bstmt = insert(BaselineRow).values(recipient_id=recipient.id, metric_key=key, **row)
        await session.execute(
            bstmt.on_conflict_do_update(
                index_elements=[BaselineRow.recipient_id, BaselineRow.metric_key], set_=row
            )
        )


async def recompute_day(
    session: AsyncSession, recipient_id: uuid.UUID, day: date, changed_days: Iterable[date] = ()
) -> Snapshot | None:
    """Пересчитать снимок и затронутые изменением снимки текущей нормы."""
    recipient = await session.get(
        CareRecipient, recipient_id, with_for_update={"key_share": True}, populate_existing=True
    )
    if recipient is None:
        return None
    reset_day = today_for(recipient, recipient.baseline_reset_at) if recipient.baseline_reset_at else None
    if reset_day is not None and day < reset_day:
        return None
    earlier = {d for d in changed_days if d < day and (reset_day is None or reset_day <= d)}
    if earlier:
        # Изменение результата может повлиять на медиану, перенос monthly и саму норму в следующих снимках.
        earlier.update(
            await session.scalars(
                select(IndexSnapshot.day).where(
                    IndexSnapshot.recipient_id == recipient_id,
                    IndexSnapshot.day >= min(earlier),
                    IndexSnapshot.day < day,
                )
            )
        )
    observations = await load_observations(session, recipient)
    for earlier_day in sorted(earlier):
        await save_snapshot(session, recipient_id, compute_snapshot(earlier_day, observations))
    snap = compute_snapshot(day, observations)
    await save_snapshot(session, recipient_id, snap)
    await save_baselines(session, recipient, snap)
    return snap


def today_for(recipient: CareRecipient, now: datetime) -> date:
    return now.astimezone(ZoneInfo(recipient.timezone)).date()


async def reset_baseline(session: AsyncSession, recipient: CareRecipient, now: datetime) -> None:
    """Сбросить норму под блокировкой подопечного, сохранив историю до местного дня сброса."""
    recipient.baseline_reset_at = now
    await session.execute(delete(BaselineRow).where(BaselineRow.recipient_id == recipient.id))
    day = today_for(recipient, now)
    await session.execute(
        update(IndexSnapshot)
        .where(IndexSnapshot.recipient_id == recipient.id, IndexSnapshot.day > day)
        .values(value=None, domains={}, metrics_used={}, baseline_ready=False)
    )
    await save_snapshot(session, recipient.id, Snapshot(day=day, value=None, baseline_ready=False))


async def _rule_alert_history(
    session: AsyncSession, recipient_id: uuid.UUID, day: date, tz: ZoneInfo, result_ids: set[str]
) -> tuple[list[tuple[str, date]], set[tuple[str, str]]]:
    first_day = day - timedelta(days=rules.SPAM_DAYS - 1)
    end_day = day + timedelta(days=rules.SPAM_DAYS)
    alert_day = Alert.payload["day"].astext
    result_id = Alert.payload["result_id"].astext
    saved = await session.execute(
        select(Alert.kind, Alert.created_at, alert_day, result_id).where(
            Alert.recipient_id == recipient_id,
            Alert.kind.in_(("decline", "clock_drop")),
            or_(
                and_(alert_day >= first_day.isoformat(), alert_day < end_day.isoformat()),
                and_(
                    alert_day.is_(None),
                    Alert.created_at >= datetime.combine(first_day, time.min, tzinfo=tz),
                    Alert.created_at < datetime.combine(end_day, time.min, tzinfo=tz),
                ),
                result_id.in_(result_ids),
            ),
        )
    )
    recent_alerts: list[tuple[str, date]] = []
    alerted_results: set[tuple[str, str]] = set()
    for kind, created, day_text, source_id in saved:
        recent_alerts.append(
            (kind, date.fromisoformat(day_text) if day_text else created.astimezone(tz).date())
        )
        if source_id is not None:
            alerted_results.add((kind, source_id))
    return recent_alerts, alerted_results


async def run_rules(
    session: AsyncSession, recipient_id: uuid.UUID, day: date, *, now: datetime | None = None
) -> list[Alert]:
    """Применить R1–R3 и R5 за местный день. Вызывающий завершает транзакцию."""
    # FOR NO KEY UPDATE сериализует запуски для подопечного и совместим с проверкой внешних ключей.
    recipient = await session.scalar(
        select(CareRecipient)
        .where(CareRecipient.id == recipient_id)
        .with_for_update(key_share=True)
        .execution_options(populate_existing=True)
    )
    if recipient is None:
        return []
    tz = ZoneInfo(recipient.timezone)
    obs, first_excluded_day = await _observation_history(session, recipient)
    window_start = day - timedelta(days=rules.R2_WINDOW_DAYS - 1)
    reset_day = recipient.baseline_reset_at.astimezone(tz).date() if recipient.baseline_reset_at else None
    # Позднее исключение меняет и снимки последующих дней. Для правил освежаем значения
    # существующих снимков, которые могли учитывать исключённые результаты или прежнюю норму.
    refresh_from = first_excluded_day
    if reset_day is not None and reset_day >= window_start:
        window_start = reset_day
        refresh_from = reset_day
    rows = await session.execute(
        select(IndexSnapshot.day, IndexSnapshot.value).where(
            IndexSnapshot.recipient_id == recipient_id,
            IndexSnapshot.day >= window_start,
            IndexSnapshot.day <= day,
        )
    )
    snapshots = {
        d: compute_snapshot(d, obs).value if refresh_from is not None and d >= refresh_from else value
        for d, value in rows
    }
    clock = [o for o in obs.get("clock_total", []) if o.day <= day]
    orientation = [o for o in obs.get("orientation_score", []) if o.day <= day]
    result_ids = {str(tests[-1].result_id) for tests in (clock, orientation) if tests}
    recent_alerts, alerted_results = await _rule_alert_history(session, recipient_id, day, tz, result_ids)
    hits = rules.evaluate_rules(
        day,
        snapshots,
        clock=clock,
        clock_baseline=baseline_for(REGISTRY["clock_total"], clock, as_of=day),
        orientation=orientation,
        orientation_baseline=baseline_for(REGISTRY["orientation_score"], orientation, as_of=day),
        education_years=recipient.education_years,
        reads_writes=recipient.reads_writes,
        recent_alerts=recent_alerts,
        alerted_results=alerted_results,
    )
    created: list[Alert] = []
    for hit in hits:
        payload = {"rule": hit.rule, "day": day.isoformat(), **hit.payload}
        if hit.result_id is not None:
            payload["result_id"] = str(hit.result_id)
        alert = Alert(
            recipient_id=recipient_id,
            kind=hit.kind,
            severity=hit.severity,
            payload=payload,
            created_at=now,
        )
        session.add(alert)
        created.append(alert)
    if created:
        await session.flush()
    return created
