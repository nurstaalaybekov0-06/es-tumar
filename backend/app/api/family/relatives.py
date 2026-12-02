"""Родные в кабинете семьи: базовый список без фото (ТЗ 8.10.1, 10.3; задача 5.0). Чужое — 404."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Request, Response
from sqlalchemy import select

from app.api.deps import CurrentUser, Member, Session
from app.errors import AppError, ErrorResponse, not_found
from app.middleware import MAX_JSON_BODY, BodySizeLimitRoute
from app.models import CareCircleMember, Relative
from app.schemas.relatives import RelativeCreate, RelativeOut, RelativePatch
from app.services.relatives import relative_files, relatives_out
from app.services.storage import Storage, StorageError

router = APIRouter(tags=["relatives"], route_class=BodySizeLimitRoute)


def _now() -> datetime:
    return datetime.now(UTC)


def _storage(request: Request) -> Storage:
    return request.app.state.storage


async def _own(session: Session, relative_id: uuid.UUID, user: CurrentUser) -> Relative:
    relative = await session.scalar(
        select(Relative)
        .join(CareCircleMember, CareCircleMember.recipient_id == Relative.recipient_id)
        .where(Relative.id == relative_id, CareCircleMember.user_id == user.id)
        .with_for_update(of=Relative)
    )
    if relative is None:
        raise not_found()
    return relative


@router.get("/recipients/{rid}/relatives", response_model=list[RelativeOut])
async def list_relatives(member: Member, session: Session, request: Request) -> list[RelativeOut]:
    rows = await session.scalars(
        select(Relative)
        .where(Relative.recipient_id == member.recipient_id)
        .order_by(Relative.sort_order, Relative.created_at, Relative.id)
    )
    return await relatives_out(_storage(request), list(rows))


@router.post(
    "/recipients/{rid}/relatives", response_model=RelativeOut, status_code=201, max_body_size=MAX_JSON_BODY
)
async def create_relative(
    body: RelativeCreate, member: Member, session: Session, request: Request
) -> RelativeOut:
    now = _now()
    relative = Relative(
        recipient_id=member.recipient_id,
        created_by=member.user_id,
        created_at=now,
        updated_at=now,
        **body.model_dump(),
    )
    session.add(relative)
    await session.commit()
    return (await relatives_out(_storage(request), [relative]))[0]


@router.patch("/relatives/{relative_id}", response_model=RelativeOut, max_body_size=MAX_JSON_BODY)
async def patch_relative(
    relative_id: uuid.UUID, body: RelativePatch, user: CurrentUser, session: Session, request: Request
) -> RelativeOut:
    relative = await _own(session, relative_id, user)
    changes = body.model_dump(exclude_unset=True)
    is_emergency = changes.get("is_emergency", relative.is_emergency)
    phone = changes["phone"] if "phone" in changes else relative.phone
    if is_emergency and not phone:
        raise AppError(422, "PHONE_REQUIRED", "An emergency contact needs a phone number")
    for field, value in changes.items():
        setattr(relative, field, value)
    relative.updated_at = _now()
    await session.commit()
    return (await relatives_out(_storage(request), [relative]))[0]


@router.delete(
    "/relatives/{relative_id}",
    status_code=204,
    response_class=Response,
    responses={503: {"model": ErrorResponse, "description": "Хранилище файлов недоступно"}},
)
async def delete_relative(
    relative_id: uuid.UUID, user: CurrentUser, session: Session, request: Request
) -> Response:
    """Удалить родного вместе с фото и голосом (ТЗ 10.3)."""
    relative = await _own(session, relative_id, user)
    try:
        await _storage(request).delete(relative_files(relative))
    except StorageError as exc:
        raise AppError(503, "STORAGE_UNAVAILABLE", "File storage is not available") from exc
    await session.delete(relative)
    await session.commit()
    return Response(status_code=204)
