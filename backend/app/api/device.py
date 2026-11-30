"""Телефон пожилого (ТЗ 4.3, 10.6): привязка по коду, профиль, согласие, heartbeat."""

from __future__ import annotations

from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Request, Response
from sqlalchemy import update
from starlette.types import Receive, Scope, Send

from app.api.deps import CurrentDevice, Session
from app.errors import AppError
from app.middleware import BodySizeLimitRoute
from app.models import CareRecipient, Device, PairingCode
from app.ratelimit import device_pair_rate_limit
from app.schemas.devices import DeviceMe, HeartbeatIn, HeartbeatOut, PairedRecipient, PairIn, PairOut
from app.security import hash_token, new_token

MORNING_START = time(5, 0)  # утренняя отметка считается с 05:00 местного (ТЗ 8.19)
USER_AGENT_MAX = 300


class PairRoute(BodySizeLimitRoute):
    """Лимит 5 попыток за 10 минут с IP проверяется до разбора тела (ТЗ 4.3, 12)."""

    async def handle(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["method"] in self.methods and (response := device_pair_rate_limit(scope)) is not None:
            await response(scope, receive, send)
            return
        await super().handle(scope, receive, send)


pair_router = APIRouter(prefix="/device", tags=["device"], route_class=PairRoute)
router = APIRouter(prefix="/device", tags=["device"])


@pair_router.post("/pair", response_model=PairOut)
async def pair(body: PairIn, request: Request, session: Session) -> PairOut:
    """Код одноразовый: занимаем его атомарно; просроченный, использованный и неизвестный неотличимы."""
    now = datetime.now(UTC)
    claimed = await session.execute(
        update(PairingCode)
        .where(PairingCode.code == body.code, PairingCode.used_at.is_(None), PairingCode.expires_at > now)
        .values(used_at=now)
        .returning(PairingCode.recipient_id)
    )
    recipient_id = claimed.scalar_one_or_none()
    if recipient_id is None:
        await session.rollback()
        raise AppError(400, "PAIRING_CODE_INVALID", "The code is wrong or expired. Ask for a new code")
    recipient = await session.get(CareRecipient, recipient_id)
    if recipient is None:
        await session.rollback()
        raise AppError(400, "PAIRING_CODE_INVALID", "The code is wrong or expired. Ask for a new code")
    token = new_token()
    user_agent = (request.headers.get("user-agent") or "")[:USER_AGENT_MAX] or None
    session.add(
        Device(
            recipient_id=recipient_id, token_hash=hash_token(token), label=body.label, user_agent=user_agent
        )
    )
    await session.commit()
    return PairOut(
        device_token=token,
        recipient=PairedRecipient(
            id=recipient.id, display_name=recipient.display_name, locale=recipient.locale
        ),  # type: ignore[arg-type]
    )


def _checked_in_today(recipient: CareRecipient, now: datetime) -> bool:
    if recipient.last_checkin_at is None:
        return False
    tz = ZoneInfo(recipient.timezone)
    local_now = now.astimezone(tz)
    morning = datetime.combine(local_now.date(), MORNING_START, tzinfo=tz)
    if local_now < morning:
        morning -= timedelta(days=1)
    return recipient.last_checkin_at >= morning


async def _recipient(session: Session, device: CurrentDevice) -> CareRecipient:
    recipient = await session.get(CareRecipient, device.recipient_id)
    if recipient is None:
        raise AppError(
            401, "DEVICE_UNAUTHORIZED", "Authentication required", headers={"WWW-Authenticate": "Bearer"}
        )
    return recipient


@router.get("/me", response_model=DeviceMe)
async def device_me(device: CurrentDevice, session: Session) -> DeviceMe:
    r = await _recipient(session, device)
    return DeviceMe(
        id=r.id,
        display_name=r.display_name,
        locale=r.locale,  # type: ignore[arg-type]
        grammatical_gender=r.grammatical_gender,  # type: ignore[arg-type]
        timezone=r.timezone,
        home_address=r.home_address,
        home_lat=r.home_lat,
        home_lng=r.home_lng,
        support_level=r.support_level,  # type: ignore[arg-type]
        wears_glasses=r.wears_glasses,
        hearing_aid=r.hearing_aid,
        show_results_to_elder=r.show_results_to_elder,
        checkin_enabled=r.checkin_enabled,
        checkin_deadline=r.checkin_deadline,
        checked_in_today=_checked_in_today(r, datetime.now(UTC)),
        fall_detection_enabled=r.fall_detection_enabled,
        consent_given=r.device_consent_at is not None,
    )


@router.post("/consent", status_code=204, response_class=Response)
async def device_consent(device: CurrentDevice, session: Session) -> Response:
    """Согласие самого пожилого при первом запуске (ТЗ 4.3, п. 6)."""
    r = await _recipient(session, device)
    if r.device_consent_at is None:
        r.device_consent_at = datetime.now(UTC)
        await session.commit()
    return Response(status_code=204)


@router.post("/heartbeat", response_model=HeartbeatOut)
async def heartbeat(body: HeartbeatIn, device: CurrentDevice, session: Session) -> HeartbeatOut:
    """Отметка «был в приложении»; координаты и геозона — задача 5.1 (ТЗ 8.9.2)."""
    now = datetime.now(UTC)
    if (body.lat is None) != (body.lng is None):
        raise AppError(422, "VALIDATION_ERROR", "lat and lng must be set together")
    r = await _recipient(session, device)
    r.last_seen_at = now
    await session.execute(update(Device).where(Device.id == device.device_id).values(last_seen_at=now))
    await session.commit()
    return HeartbeatOut(geofence_state=r.geofence_state)  # type: ignore[arg-type]
