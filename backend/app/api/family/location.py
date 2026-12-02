"""Семья — где сейчас и трек (ТЗ 6.1 «Безопасность», 10.4): последняя точка и `location_pings` за период."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, Query
from sqlalchemy import select

from app.api.deps import Member, Session
from app.errors import not_found
from app.models import CareRecipient, LocationPing
from app.schemas.location import LocationOut, LocationPointOut

MAX_HOURS = 168  # точки хранятся 7 дней (уборка тика, ТЗ 8.7.3)
MAX_TRACK_POINTS = 2000  # ~сутки точек раз в минуту с запасом; берём самые свежие

router = APIRouter(prefix="/recipients/{rid}", tags=["location"])


@router.get("/location", response_model=LocationOut)
async def get_location(
    member: Member,
    session: Session,
    hours: Annotated[int, Query(ge=1, le=MAX_HOURS)] = 24,
) -> LocationOut:
    recipient = await session.get(CareRecipient, member.recipient_id)
    if recipient is None:
        raise not_found()
    since = datetime.now(UTC) - timedelta(hours=hours)
    rows = list(
        await session.scalars(
            select(LocationPing)
            .where(LocationPing.recipient_id == recipient.id, LocationPing.created_at >= since)
            .order_by(LocationPing.created_at.desc(), LocationPing.id.desc())
            .limit(MAX_TRACK_POINTS)
        )
    )
    last = None
    if (
        recipient.last_lat is not None
        and recipient.last_lng is not None
        and recipient.last_location_at is not None
    ):
        last = LocationPointOut(
            lat=recipient.last_lat,
            lng=recipient.last_lng,
            accuracy_m=recipient.last_accuracy_m,
            at=recipient.last_location_at,
        )
    return LocationOut(
        last=last,
        points=[
            LocationPointOut(lat=p.lat, lng=p.lng, accuracy_m=p.accuracy_m, at=p.created_at)
            for p in reversed(rows)
        ],
        geofence_state=recipient.geofence_state,  # type: ignore[arg-type]
        geofence_state_changed_at=recipient.geofence_state_changed_at,
        safe_zone_enabled=recipient.safe_zone_enabled,
        safe_zone_radius_m=recipient.safe_zone_radius_m,
        home_lat=recipient.home_lat,
        home_lng=recipient.home_lng,
    )
