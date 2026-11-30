"""Семья — подопечные: создание, список, профиль, настройки, удаление (ТЗ 6.1, 10.3)."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Request, Response
from sqlalchemy import and_, func, select

from app.api.deps import CurrentUser, Member, Owner, Session
from app.errors import AppError
from app.models import Alert, CareCircleMember, CareRecipient, IndexSnapshot
from app.schemas.recipients import (
    NOT_NULL_FIELDS,
    RecipientCreate,
    RecipientListItem,
    RecipientOut,
    RecipientPatch,
)
from app.services.storage import Storage, recipient_prefix

router = APIRouter(prefix="/recipients", tags=["recipients"])

UNREAD_SEVERITIES = ("warning", "critical")  # баннер и бейдж — только warning и critical (ТЗ 6.1)


def _out(recipient: CareRecipient, role: str) -> RecipientOut:
    fields = {name: getattr(recipient, name) for name in RecipientOut.model_fields if name != "role"}
    return RecipientOut.model_validate({**fields, "role": role})


@router.post("", response_model=RecipientOut, status_code=201)
async def create_recipient(body: RecipientCreate, user: CurrentUser, session: Session) -> RecipientOut:
    """Мастер «Добавить близкого»: создатель становится владельцем круга заботы."""
    now = datetime.now(UTC)
    data = body.model_dump(exclude={"consent", "relation"})
    recipient = CareRecipient(**data, consent_at=now, consent_by=user.id, created_by=user.id)
    session.add(recipient)
    await session.flush()
    session.add(
        CareCircleMember(recipient_id=recipient.id, user_id=user.id, role="owner", relation=body.relation)
    )
    await session.commit()
    await session.refresh(recipient)
    return _out(recipient, "owner")


@router.get("", response_model=list[RecipientListItem])
async def list_recipients(user: CurrentUser, session: Session) -> list[RecipientListItem]:
    latest_index = (
        select(IndexSnapshot.value)
        .where(IndexSnapshot.recipient_id == CareRecipient.id)
        .order_by(IndexSnapshot.day.desc())
        .limit(1)
        .scalar_subquery()
    )
    unread = (
        select(func.count(Alert.id))
        .where(
            and_(
                Alert.recipient_id == CareRecipient.id,
                Alert.acknowledged_at.is_(None),
                Alert.severity.in_(UNREAD_SEVERITIES),
            )
        )
        .scalar_subquery()
    )
    rows = await session.execute(
        select(CareRecipient, CareCircleMember.role, latest_index, unread)
        .join(CareCircleMember, CareCircleMember.recipient_id == CareRecipient.id)
        .where(CareCircleMember.user_id == user.id)
        .order_by(CareRecipient.created_at)
    )
    return [
        RecipientListItem(
            id=r.id,
            display_name=r.display_name,
            full_name=r.full_name,
            support_level=r.support_level,  # type: ignore[arg-type]
            signal_level=r.signal_level,  # type: ignore[arg-type]
            last_seen_at=r.last_seen_at,
            index_value=index_value,
            unread_alerts=unread_count or 0,
            role=role,  # type: ignore[arg-type]
        )
        for r, role, index_value, unread_count in rows
    ]


async def _load(session: Session, rid: uuid.UUID) -> CareRecipient:
    recipient = await session.get(CareRecipient, rid)
    if recipient is None:  # членство уже проверено; запись могли удалить параллельно
        raise AppError(404, "NOT_FOUND", "Not found")
    return recipient


@router.get("/{rid}", response_model=RecipientOut)
async def get_recipient(rid: uuid.UUID, member: Member, session: Session) -> RecipientOut:
    return _out(await _load(session, rid), member.role)


@router.patch("/{rid}", response_model=RecipientOut)
async def patch_recipient(
    rid: uuid.UUID, body: RecipientPatch, member: Member, session: Session
) -> RecipientOut:
    recipient = await _load(session, rid)
    changes = body.model_dump(exclude_unset=True)
    for field in NOT_NULL_FIELDS & changes.keys():
        if changes[field] is None:
            raise AppError(422, "VALIDATION_ERROR", f"{field} cannot be null")
    if "support_level" in changes and changes["support_level"] != recipient.support_level:
        # Смена режима отмечается на графике и в сессиях (ТЗ 8.6.3); система сама режим не меняет (ТЗ 8.16.1).
        recipient.support_level_changed_at = datetime.now(UTC)
    for field, value in changes.items():
        setattr(recipient, field, value)
    await session.commit()
    await session.refresh(recipient)
    return _out(recipient, member.role)


@router.delete("/{rid}", status_code=204, response_class=Response)
async def delete_recipient(rid: uuid.UUID, owner: Owner, request: Request, session: Session) -> Response:
    """Удалить подопечного и все данные: файлы Storage и строки БД каскадом (ТЗ 10.3, 12). Только владелец."""
    recipient = await _load(session, rid)
    storage: Storage = request.app.state.storage
    try:
        await storage.delete_prefix(recipient_prefix(rid))
    except Exception as exc:  # файлы не удалились — данные БД не трогаем, чтобы повторить удаление
        raise AppError(502, "STORAGE_DELETE_FAILED", "Could not delete files, try again") from exc
    await session.delete(recipient)
    await session.commit()
    return Response(status_code=204)
