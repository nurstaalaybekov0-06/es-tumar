"""Телефон пожилого (ТЗ 4.3, 10.6): привязка по коду, профиль, согласие, heartbeat."""

from __future__ import annotations

from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Request, Response
from sqlalchemy import func, select, update
from starlette.types import Receive, Scope, Send

from app.api.deps import CurrentDevice, Session
from app.errors import AppError, ErrorResponse
from app.middleware import MAX_JSON_BODY, BodySizeLimitRoute
from app.models import CareRecipient, Device, PairingCode
from app.ratelimit import device_pair_rate_limit
from app.schemas.devices import (
    CheckinIn,
    DeviceMe,
    HeartbeatIn,
    HeartbeatOut,
    PairedRecipient,
    PairIn,
    PairOut,
)
from app.schemas.location import FallIn, SosIn, SosOut
from app.security import hash_token, new_token
from app.services import geofence
from app.services.location import apply_point, lock_recipient, raise_fall, raise_sos
from app.services.messages import device_messages
from app.services.relatives import device_relatives
from app.services.reminders import CLIENT_TS_MAX_AGE
from app.services.sessions import next_check_in_days, practiced_today, screenings_done
from app.services.telegram import deliver

MORNING_START = time(5, 0)  # утренняя отметка считается с 05:00 местного (ТЗ 8.19)
USER_AGENT_MAX = 300
NO_STORE = {"Cache-Control": "no-store"}


class PairRoute(BodySizeLimitRoute):
    """Лимит 5 попыток за 10 минут с IP проверяется до разбора тела (ТЗ 4.3, 12)."""

    async def handle(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["method"] in self.methods and (response := device_pair_rate_limit(scope)) is not None:
            await response(scope, receive, send)
            return
        await super().handle(scope, receive, send)


pair_router = APIRouter(prefix="/device", tags=["device"], route_class=PairRoute)
router = APIRouter(prefix="/device", tags=["device"])


def _invalid_pairing_code() -> AppError:
    return AppError(400, "PAIRING_CODE_INVALID", "The code is wrong or expired. Ask for a new code")


@pair_router.post(
    "/pair",
    max_body_size=MAX_JSON_BODY,
    response_model=PairOut,
    responses={
        400: {"model": ErrorResponse, "description": "Недействительный код привязки"},
        413: {"model": ErrorResponse, "description": "Тело запроса больше 1 МБ"},
        429: {
            "model": ErrorResponse,
            "description": "Больше 5 попыток за 10 минут с одного IP",
            "headers": {
                "Retry-After": {
                    "description": "Секунды до освобождения квоты",
                    "schema": {"type": "integer", "minimum": 1},
                }
            },
        },
    },
)
async def pair(body: PairIn, request: Request, response: Response, session: Session) -> PairOut:
    """Код одноразовый: занимаем его атомарно; просроченный, использованный и неизвестный неотличимы."""
    # Удаление подопечного блокирует родительскую запись раньше его кодов и устройств.
    candidate = (
        await session.execute(
            select(PairingCode.id, CareRecipient.id, CareRecipient.display_name, CareRecipient.locale)
            .select_from(PairingCode)
            .join(CareRecipient)
            .where(
                PairingCode.code == body.code,
                PairingCode.used_at.is_(None),
                PairingCode.expires_at > datetime.now(UTC),
            )
            .with_for_update(read=True, key_share=True, of=CareRecipient)
        )
    ).one_or_none()
    if candidate is None:
        raise _invalid_pairing_code()
    code_id, recipient_id, display_name, locale = candidate
    now = datetime.now(UTC)
    expires_at = await session.scalar(
        update(PairingCode)
        .where(PairingCode.id == code_id, PairingCode.used_at.is_(None), PairingCode.expires_at > now)
        .values(used_at=now)
        .returning(PairingCode.expires_at)
    )
    # UPDATE может ждать блокировку кода. Незавершённая транзакция откатится при выходе из сессии.
    if expires_at is None or expires_at <= datetime.now(UTC):
        raise _invalid_pairing_code()
    token = new_token()
    user_agent = request.headers.get("user-agent", "").replace("\x00", "")[:USER_AGENT_MAX] or None
    session.add(
        Device(
            recipient_id=recipient_id, token_hash=hash_token(token), label=body.label, user_agent=user_agent
        )
    )
    result = PairOut(
        device_token=token,
        recipient=PairedRecipient(id=recipient_id, display_name=display_name, locale=locale),
    )
    await session.commit()
    response.headers.update(NO_STORE)
    return result


def _checked_in_today(recipient: CareRecipient, now: datetime) -> bool:
    if recipient.last_checkin_at is None:
        return False
    tz = ZoneInfo(recipient.timezone)
    local_now = now.astimezone(tz)
    morning = datetime.combine(local_now.date(), MORNING_START, tzinfo=tz)
    if local_now < morning:
        morning -= timedelta(days=1)
    return morning <= recipient.last_checkin_at <= now


def _device_unauthorized() -> AppError:
    return AppError(
        401, "DEVICE_UNAUTHORIZED", "Authentication required", headers={"WWW-Authenticate": "APIKey"}
    )


async def _recipient(session: Session, device: CurrentDevice) -> CareRecipient:
    recipient = await session.get(CareRecipient, device.recipient_id)
    if recipient is None:
        raise _device_unauthorized()
    return recipient


@router.get("/me", response_model=DeviceMe)
async def device_me(
    device: CurrentDevice, session: Session, request: Request, response: Response
) -> DeviceMe:
    r = await _recipient(session, device)
    now = datetime.now(UTC)
    response.headers.update(NO_STORE)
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
        checked_in_today=_checked_in_today(r, now),
        fall_detection_enabled=r.fall_detection_enabled,
        consent_given=r.device_consent_at is not None,
        test_due=await next_check_in_days(session, r, now) == 0,
        practiced_today=await practiced_today(session, r, now),
        screenings_done=await screenings_done(session, r),
        messages=await device_messages(session, request.app.state.storage, r.id, now),
        relatives=await device_relatives(session, request.app.state.storage, r.id),
    )


@router.post("/consent", status_code=204, response_class=Response)
async def device_consent(device: CurrentDevice, session: Session) -> Response:
    """Согласие самого пожилого при первом запуске (ТЗ 4.3, п. 6)."""
    await session.execute(
        update(CareRecipient)
        .where(CareRecipient.id == device.recipient_id, CareRecipient.device_consent_at.is_(None))
        .values(device_consent_at=datetime.now(UTC))
    )
    await session.commit()
    return Response(status_code=204)


@router.post("/heartbeat", response_model=HeartbeatOut)
async def heartbeat(
    body: HeartbeatIn, device: CurrentDevice, session: Session, request: Request
) -> HeartbeatOut:
    """Отметка «был в приложении»; с координатами — точка, трек и геозона (ТЗ 8.9.2)."""
    now = datetime.now(UTC)
    if (body.lat is None) != (body.lng is None):
        raise AppError(422, "VALIDATION_ERROR", "lat and lng must be set together")
    recipient = await lock_recipient(session, device.recipient_id)
    if recipient is None:
        raise _device_unauthorized()
    recipient.last_seen_at = max(recipient.last_seen_at or now, now)
    messages = []
    if body.lat is not None and body.lng is not None:
        point = geofence.Point(body.lat, body.lng, body.accuracy)
        messages = await apply_point(session, recipient, point, now)
    geofence_state = recipient.geofence_state
    device_id = await session.scalar(
        update(Device)
        .where(Device.id == device.device_id, Device.revoked_at.is_(None))
        .values(
            last_seen_at=func.greatest(Device.last_seen_at, now),
            fall_sensor=body.fall_sensor if body.fall_sensor is not None else Device.fall_sensor,
        )
        .returning(Device.id)
    )
    if device_id is None:
        raise _device_unauthorized()
    await session.commit()
    await deliver(session, request.app.state.telegram, messages)
    return HeartbeatOut(geofence_state=geofence_state)  # type: ignore[arg-type]


@router.post("/checkin", status_code=204, response_class=Response)
async def checkin(body: CheckinIn, device: CurrentDevice, session: Session) -> Response:
    """Утренняя отметка «Я в порядке» (ТЗ 8.19).

    Повтор из outbox ничего не портит: остаётся самое позднее нажатие.
    """
    now = datetime.now(UTC)
    # Нажатие без сети приходит позже: правдоподобное время с телефона, иначе — время сервера.
    # Вчерашнее нажатие сегодняшнюю отметку не засчитает: она считается с 05:00 местного.
    plausible = body.client_ts is not None and now - CLIENT_TS_MAX_AGE <= body.client_ts <= now
    at = body.client_ts if plausible and body.client_ts is not None else now
    recipient = await lock_recipient(session, device.recipient_id)
    if recipient is None:
        raise _device_unauthorized()
    recipient.last_checkin_at = max(recipient.last_checkin_at or at, at)
    recipient.last_seen_at = max(recipient.last_seen_at or now, now)
    device_id = await session.scalar(
        update(Device)
        .where(Device.id == device.device_id, Device.revoked_at.is_(None))
        .values(last_seen_at=func.greatest(Device.last_seen_at, now))
        .returning(Device.id)
    )
    if device_id is None:
        raise _device_unauthorized()
    await session.commit()
    return Response(status_code=204)


@router.post("/sos", response_model=SosOut, status_code=201)
async def sos(body: SosIn, device: CurrentDevice, session: Session, request: Request) -> SosOut:
    """«Мне плохо» или «Я потерялся»: тревога `critical` и Telegram кругу с точкой (ТЗ 8.9.1)."""
    now = datetime.now(UTC)
    recipient = await lock_recipient(session, device.recipient_id)
    if recipient is None:
        raise _device_unauthorized()
    point = None
    if body.lat is not None and body.lng is not None:
        point = geofence.Point(body.lat, body.lng, body.accuracy)
    alert, messages = await raise_sos(session, recipient, body.kind, point, body.client_ts, now)
    result = SosOut(alert_id=alert.id)
    await session.commit()
    await deliver(session, request.app.state.telegram, messages)
    return result


@router.post("/fall", response_model=SosOut, status_code=201)
async def fall(body: FallIn, device: CurrentDevice, session: Session, request: Request) -> SosOut:
    """Ответ на проверку падения (ТЗ 8.9.3).

    «Нужна помощь» и нет ответа — `critical` с точкой, «Я в порядке» — `info`.
    """
    now = datetime.now(UTC)
    recipient = await lock_recipient(session, device.recipient_id)
    if recipient is None:
        raise _device_unauthorized()
    point = None
    if body.lat is not None and body.lng is not None:
        point = geofence.Point(body.lat, body.lng, body.accuracy)
    alert, messages = await raise_fall(
        session, recipient, body.response, body.peak_g, point, body.client_ts, now
    )
    result = SosOut(alert_id=alert.id)
    await session.commit()
    await deliver(session, request.app.state.telegram, messages)
    return result
