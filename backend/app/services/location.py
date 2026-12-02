"""Точки телефона в БД: `last_*`, `location_pings`, геозона и SOS (ТЗ 8.9.1–8.9.2).

Функции не коммитят и ничего не отправляют: вызывающий держит блокировку подопечного,
коммитит и передаёт сообщения в `telegram.deliver`.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Alert, CareRecipient, LocationPing
from app.services import geofence
from app.services.signal_store import refresh_signals
from app.services.telegram import Outgoing, is_delayed

DISTANCE_ROUND_M = 10  # «≈{dist} м от дома» в Telegram
SosKind = Literal["sos", "lost"]


async def lock_recipient(session: AsyncSession, recipient_id: uuid.UUID) -> CareRecipient | None:
    """FOR NO KEY UPDATE: сериализует точки одного подопечного (одна тревога на один выход)."""
    return await session.scalar(
        select(CareRecipient)
        .where(CareRecipient.id == recipient_id)
        .with_for_update(key_share=True)
        .execution_options(populate_existing=True)
    )


def _location(point: geofence.Point) -> tuple[float, float, float | None]:
    return point.lat, point.lng, point.accuracy_m


def save_point(session: AsyncSession, recipient: CareRecipient, point: geofence.Point, at: datetime) -> None:
    """Пишет точку в `location_pings`; `last_*` — только если точка не старше уже известной."""
    session.add(
        LocationPing(
            recipient_id=recipient.id,
            lat=point.lat,
            lng=point.lng,
            accuracy_m=point.accuracy_m,
            created_at=at,
        )
    )
    if recipient.last_location_at is None or at >= recipient.last_location_at:
        recipient.last_lat, recipient.last_lng = point.lat, point.lng
        recipient.last_accuracy_m = point.accuracy_m
        recipient.last_location_at = at


def zone_of(recipient: CareRecipient) -> geofence.Zone:
    return geofence.Zone(
        recipient.safe_zone_enabled, recipient.home_lat, recipient.home_lng, recipient.safe_zone_radius_m
    )


def track_of(recipient: CareRecipient) -> geofence.Track:
    return geofence.Track(
        recipient.geofence_state,  # type: ignore[arg-type]
        recipient.outside_candidate_since,
        recipient.outside_candidate_count,
    )


async def apply_point(
    session: AsyncSession, recipient: CareRecipient, point: geofence.Point, now: datetime
) -> list[Outgoing]:
    """Живая точка heartbeat: сохранить и прогнать через геозону. Возвращает сообщения для Telegram."""
    save_point(session, recipient, point, now)
    result = geofence.step(track_of(recipient), zone_of(recipient), point, now, ZoneInfo(recipient.timezone))
    recipient.geofence_state = result.track.state
    recipient.outside_candidate_since = result.track.candidate_since
    recipient.outside_candidate_count = result.track.candidate_count
    if result.changed:
        recipient.geofence_state_changed_at = now
    if result.event is None or result.severity is None or result.distance_m is None:
        return []
    dist = int(round(result.distance_m / DISTANCE_ROUND_M) * DISTANCE_ROUND_M)
    kind = "geofence_exit" if result.event == "exit" else "geofence_return"
    alert = Alert(
        id=uuid.uuid4(),
        recipient_id=recipient.id,
        kind=kind,
        severity=result.severity,
        created_at=now,
        payload={
            "lat": point.lat,
            "lng": point.lng,
            "accuracy": point.accuracy_m,
            "distance_m": dist,
            "night": result.night,
        },
    )
    session.add(alert)
    if result.event == "return":
        return [Outgoing(recipient.id, "geofence_return", {}, alert.id)]
    template = "geofence_exit_night" if result.night else "geofence_exit"
    messages = [Outgoing(recipient.id, template, {"dist": dist}, alert.id, location=_location(point))]
    await session.flush()
    return messages + await refresh_signals(session, recipient.id, now)


async def raise_point_alert(
    session: AsyncSession,
    recipient: CareRecipient,
    *,
    kind: str,
    severity: str,
    template: str,
    point: geofence.Point | None,
    client_ts: datetime | None,
    now: datetime,
    payload: dict | None = None,
    refresh: bool = False,
) -> tuple[Alert, list[Outgoing]]:
    """Тревога с необязательной точкой: SOS, «Я потерялся», падение (ТЗ 8.9.1, 8.9.3).

    Повтор из outbox с тем же `client_ts` не создаёт вторую тревогу. `refresh` — пересчитать сигналы.
    """
    client_iso = client_ts.isoformat() if client_ts else None
    if client_iso is not None:
        existing = await session.scalar(
            select(Alert).where(
                Alert.recipient_id == recipient.id,
                Alert.kind == kind,
                Alert.payload["client_ts"].astext == client_iso,
            )
        )
        if existing is not None:
            return existing, []
    # Точка из outbox могла быть снята раньше: время точки — когда её отправил телефон.
    at = min(client_ts, now) if client_ts else now
    if point is not None:
        save_point(session, recipient, point, at)
    alert = Alert(
        id=uuid.uuid4(),
        recipient_id=recipient.id,
        kind=kind,
        severity=severity,
        created_at=now,
        payload={
            **(payload or {}),
            "lat": point.lat if point else None,
            "lng": point.lng if point else None,
            "accuracy": point.accuracy_m if point else None,
            "client_ts": client_iso,
        },
    )
    session.add(alert)
    params: dict = {"time": at.astimezone(ZoneInfo(recipient.timezone)).strftime("%H:%M")}
    if point is not None:
        params.update(lat=point.lat, lng=point.lng)
        if point.accuracy_m is not None:
            params["acc"] = round(point.accuracy_m)
    message = Outgoing(
        recipient.id,
        template,
        params,
        alert.id,
        location=_location(point) if point else None,
        delayed=is_delayed(client_ts, now),
    )
    messages = [message]
    if refresh:
        await session.flush()
        messages += await refresh_signals(session, recipient.id, now)
    return alert, messages


async def raise_sos(
    session: AsyncSession,
    recipient: CareRecipient,
    kind: SosKind,
    point: geofence.Point | None,
    client_ts: datetime | None,
    now: datetime,
) -> tuple[Alert, list[Outgoing]]:
    """SOS или «Я потерялся»: тревога `critical` и Telegram с точкой (ТЗ 8.9.1).

    `lost` — сильный сигнал быта (ТЗ 8.24.1): уровень сигналов пересчитывается.
    """
    return await raise_point_alert(
        session,
        recipient,
        kind=kind,
        severity="critical",
        template=kind,
        point=point,
        client_ts=client_ts,
        now=now,
        refresh=kind == "lost",
    )


FallResponse = Literal["needs_help", "no_response", "confirmed_ok"]
FALL_TEMPLATES: dict[str, str] = {"needs_help": "fall_help", "no_response": "fall", "confirmed_ok": "fall_ok"}


async def raise_fall(
    session: AsyncSession,
    recipient: CareRecipient,
    response: FallResponse,
    peak_g: float,
    point: geofence.Point | None,
    client_ts: datetime | None,
    now: datetime,
) -> tuple[Alert, list[Outgoing]]:
    """Падение (ТЗ 8.9.3): «Нужна помощь» или нет ответа — `critical` с точкой; «Я в порядке» — `info`.

    Падения без «Я в порядке» — источник «Быт» в сигналах (≥ 2 за 60 дней), поэтому пересчёт.
    """
    ok = response == "confirmed_ok"
    # «Я в порядке» — короткое сообщение без точки: человек ответил сам.
    return await raise_point_alert(
        session,
        recipient,
        kind="fall",
        severity="info" if ok else "critical",
        template=FALL_TEMPLATES[response],
        point=None if ok else point,
        client_ts=client_ts,
        now=now,
        payload={"response": response, "peak_g": round(peak_g, 2)},
        refresh=not ok,
    )
