"""Семья — код привязки телефона пожилого и устройства (ТЗ 4.3, 10.3)."""

from __future__ import annotations

import secrets
import uuid
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Request, Response
from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert

from app.api.deps import CurrentUser, Member, Session
from app.errors import AppError, not_found
from app.models import CareRecipient, Device, PairingCode
from app.schemas.devices import DeviceOut, PairingCodeOut

router = APIRouter(prefix="/recipients/{rid}", tags=["devices"])

PAIRING_CODE_TTL = timedelta(minutes=15)  # ТЗ 4.1: код живёт 15 минут
PAIRING_CODE_ATTEMPTS = 10


def _random_code() -> str:
    return f"{secrets.randbelow(10**6):06d}"


@router.post("/pairing-code", response_model=PairingCodeOut, status_code=201)
async def create_pairing_code(
    rid: uuid.UUID, member: Member, user: CurrentUser, request: Request, response: Response, session: Session
) -> PairingCodeOut:
    """6-значный одноразовый код + ссылка для QR (`/app/pair?code=…`)."""
    # Сохраняем порядок блокировок при одновременном удалении подопечного.
    recipient_id = await session.scalar(
        select(CareRecipient.id).where(CareRecipient.id == rid).with_for_update(read=True, key_share=True)
    )
    if recipient_id is None:
        raise not_found()
    unused = PairingCode.used_at.is_(None)
    # Просроченные неиспользованные коды удаляем перед вставкой: не занимают уникальный индекс (ТЗ 9).
    await session.execute(delete(PairingCode).where(unused, PairingCode.expires_at <= datetime.now(UTC)))
    for _ in range(PAIRING_CODE_ATTEMPTS):
        code = _random_code()
        expires_at = datetime.now(UTC) + PAIRING_CODE_TTL
        inserted = await session.scalar(
            insert(PairingCode)
            .values(recipient_id=rid, code=code, created_by=user.id, expires_at=expires_at)
            .on_conflict_do_nothing(index_elements=[PairingCode.code], index_where=unused)
            .returning(PairingCode.id)
        )
        if inserted is None:
            continue
        await session.commit()
        response.headers["Cache-Control"] = "no-store"
        base = request.app.state.settings.PUBLIC_FRONTEND_URL.rstrip("/")
        return PairingCodeOut(code=code, expires_at=expires_at, pair_url=f"{base}/app/pair?code={code}")
    raise AppError(503, "PAIRING_CODE_UNAVAILABLE", "Could not generate a pairing code, try again")


@router.get("/devices", response_model=list[DeviceOut])
async def list_devices(rid: uuid.UUID, member: Member, session: Session) -> list[DeviceOut]:
    rows = await session.scalars(
        select(Device)
        .where(Device.recipient_id == rid, Device.revoked_at.is_(None))
        .order_by(Device.created_at)
    )
    return [
        DeviceOut(
            id=d.id,
            label=d.label,
            created_at=d.created_at,
            last_seen_at=d.last_seen_at,
            fall_sensor=d.fall_sensor,  # type: ignore[arg-type]
        )
        for d in rows
    ]


@router.delete("/devices/{device_id}", status_code=204, response_class=Response)
async def revoke_device(rid: uuid.UUID, device_id: uuid.UUID, member: Member, session: Session) -> Response:
    """Отключить телефон: токен перестаёт действовать (→ 401, телефон возвращается на `/app/pair`)."""
    revoked = await session.scalar(
        update(Device)
        .where(Device.id == device_id, Device.recipient_id == rid, Device.revoked_at.is_(None))
        .values(revoked_at=datetime.now(UTC))
        .returning(Device.id)
    )
    if revoked is None:
        raise not_found()
    await session.commit()
    return Response(status_code=204)
