"""Семья — подопечные: создание, список, профиль, настройки, удаление (ТЗ 6.1, 10.3)."""

from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Request, Response
from sqlalchemy import delete, func, select

from app.api.deps import CurrentUser, Member, Owner, Session
from app.errors import AppError, not_found
from app.models import Alert, CareCircleMember, CareRecipient, IndexSnapshot
from app.schemas.recipients import (
    HOME_CHECKLIST_KEYS,
    OS_SETUP_KEYS,
    ChecklistsOut,
    ChecklistsPatch,
    RecipientChanges,
    RecipientCreate,
    RecipientListItem,
    RecipientOut,
    known_marks,
)
from app.services.signal_store import refresh_signals
from app.services.signals import stored_level_at
from app.services.storage import Storage, recipient_prefix
from app.services.telegram import deliver

router = APIRouter(prefix="/recipients", tags=["recipients"])
logger = logging.getLogger(__name__)

UNREAD_SEVERITIES = ("warning", "critical")  # баннер и бейдж — только warning и critical (ТЗ 6.1)


def _out(recipient: CareRecipient, role: str) -> RecipientOut:
    fields = {name: getattr(recipient, name) for name in RecipientOut.model_fields if name != "role"}
    fields["home_checklist"] = known_marks(recipient.home_checklist, HOME_CHECKLIST_KEYS)
    fields["os_setup"] = known_marks(recipient.os_setup, OS_SETUP_KEYS)
    fields["signal_level"] = stored_level_at(
        recipient.signals or {}, datetime.now(UTC), default=recipient.signal_level
    )
    return RecipientOut.model_validate({**fields, "role": role})


@router.post("", response_model=RecipientOut, status_code=201)
async def create_recipient(body: RecipientCreate, user: CurrentUser, session: Session) -> RecipientOut:
    """Мастер «Добавить близкого»: создатель становится владельцем круга заботы."""
    now = datetime.now(UTC)
    data = body.model_dump(exclude={"consent", "relation"})
    # TODO(QUESTION-21): отметка включена сразу, кроме «Под присмотром»: там рядом есть люди (ТЗ 8.19).
    data["checkin_enabled"] = body.support_level != "supervised"
    recipient = CareRecipient(**data, consent_at=now, consent_by=user.id, created_by=user.id)
    session.add(recipient)
    await session.flush()
    session.add(
        CareCircleMember(recipient_id=recipient.id, user_id=user.id, role="owner", relation=body.relation)
    )
    result = _out(recipient, "owner")
    await session.commit()
    return result


@router.get("", response_model=list[RecipientListItem])
async def list_recipients(user: CurrentUser, session: Session) -> list[RecipientListItem]:
    latest_index = (
        select(IndexSnapshot.value)
        .where(IndexSnapshot.recipient_id == CareRecipient.id, CareRecipient.support_level != "supervised")
        .order_by(IndexSnapshot.day.desc())
        .limit(1)
        .scalar_subquery()
    )
    unread = (
        select(func.count())
        .where(
            Alert.recipient_id == CareRecipient.id,
            Alert.acknowledged_at.is_(None),
            Alert.severity.in_(UNREAD_SEVERITIES),
        )
        .scalar_subquery()
    )
    rows = await session.execute(
        select(
            CareRecipient.id,
            CareRecipient.display_name,
            CareRecipient.full_name,
            CareRecipient.support_level,
            CareRecipient.signal_level,
            CareRecipient.signals,
            CareRecipient.last_seen_at,
            latest_index.label("index_value"),
            unread.label("unread_alerts"),
            CareCircleMember.role,
        )
        .join(CareCircleMember, CareCircleMember.recipient_id == CareRecipient.id)
        .where(CareCircleMember.user_id == user.id)
        .order_by(CareRecipient.created_at, CareRecipient.id)
    )
    now = datetime.now(UTC)
    items = []
    for row in rows.mappings():
        fields = dict(row)
        stored = fields.pop("signals")
        fields["signal_level"] = stored_level_at(stored or {}, now, default=fields["signal_level"])
        items.append(RecipientListItem.model_validate(fields))
    return items


async def _load_for_member(
    session: Session, rid: uuid.UUID, user_id: uuid.UUID, *, for_update: bool = False
) -> tuple[CareRecipient, str]:
    query = (
        select(CareRecipient, CareCircleMember.role)
        .join(CareCircleMember, CareCircleMember.recipient_id == CareRecipient.id)
        .where(CareRecipient.id == rid, CareCircleMember.user_id == user_id)
    )
    if for_update:
        query = query.with_for_update(of=(CareRecipient, CareCircleMember), key_share=True)
    row = (await session.execute(query)).one_or_none()
    if row is None:
        raise not_found()
    return row[0], row[1]


@router.get("/{rid}", response_model=RecipientOut)
async def get_recipient(rid: uuid.UUID, user: CurrentUser, session: Session) -> RecipientOut:
    recipient, role = await _load_for_member(session, rid, user.id)
    return _out(recipient, role)


def _zone(recipient: CareRecipient) -> tuple:
    return (
        recipient.safe_zone_enabled,
        recipient.home_lat,
        recipient.home_lng,
        recipient.safe_zone_radius_m,
    )


@router.patch("/{rid}", response_model=RecipientOut)
async def patch_recipient(
    rid: uuid.UUID, body: RecipientChanges, member: Member, session: Session, request: Request
) -> RecipientOut:
    recipient, role = await _load_for_member(session, rid, member.user_id, for_update=True)
    if body.get("support_level", recipient.support_level) != recipient.support_level:
        # Смена режима отмечается на графике и в сессиях (ТЗ 8.6.3); система сама режим не меняет (ТЗ 8.16.1).
        recipient.support_level_changed_at = datetime.now(UTC)
    zone_before = _zone(recipient)
    for field, value in body.items():
        setattr(recipient, field, value)
    if _zone(recipient) != zone_before:
        # Новый дом, радиус или включение зоны: прежнее «внутри/снаружи» больше не значит ничего,
        # иначе первая же точка дала бы ложный возврат или пропустила выход (ТЗ 8.9.2).
        recipient.geofence_state = "unknown"
        recipient.geofence_state_changed_at = datetime.now(UTC)
        recipient.outside_candidate_since = None
        recipient.outside_candidate_count = 0
    messages = []
    if {"support_level", "education_years", "timezone"} & body.keys():
        # Режим скрывает тесты, образование определяет силу clock_drop, часовой пояс — ночные события.
        await session.flush()
        messages = await refresh_signals(session, rid, datetime.now(UTC))
    result = _out(recipient, role)
    await session.commit()
    await deliver(session, request.app.state.telegram, messages)
    return result


@router.patch("/{rid}/checklists", response_model=ChecklistsOut)
async def patch_checklists(
    rid: uuid.UUID, body: ChecklistsPatch, member: Member, session: Session
) -> ChecklistsOut:
    """Отметки «Сделано» в чек-листах (ТЗ 8.25, 8.26).

    Строка блокируется, чтобы два родственника не затёрли отметки друг друга.
    """
    recipient, _ = await _load_for_member(session, rid, member.user_id, for_update=True)
    if body.home_checklist is not None:
        recipient.home_checklist = {
            **known_marks(recipient.home_checklist, HOME_CHECKLIST_KEYS),
            **body.home_checklist,
        }
    if body.os_setup is not None:
        recipient.os_setup = {**known_marks(recipient.os_setup, OS_SETUP_KEYS), **body.os_setup}
    result = ChecklistsOut.model_validate(
        {
            "home_checklist": known_marks(recipient.home_checklist, HOME_CHECKLIST_KEYS),
            "os_setup": known_marks(recipient.os_setup, OS_SETUP_KEYS),
        }
    )
    await session.commit()
    return result


@router.delete("/{rid}", status_code=204, response_class=Response)
async def delete_recipient(rid: uuid.UUID, owner: Owner, request: Request, session: Session) -> Response:
    """Удалить подопечного и все данные: файлы Storage и строки БД каскадом (ТЗ 10.3, 12). Только владелец."""
    # Загрузки напоминаний держат FOR KEY SHARE до коммита. Не даём добавить
    # файл под префиксом между удалением файлов и удалением подопечного.
    locked = await session.scalar(select(CareRecipient.id).where(CareRecipient.id == rid).with_for_update())
    if locked is None:
        raise not_found()
    storage: Storage = request.app.state.storage
    try:
        await storage.delete_prefix(recipient_prefix(rid))
    except Exception:  # Повторный запрос удалит оставшиеся файлы.
        logger.warning("STORAGE_DELETE_FAILED recipient_id=%s", rid)
        raise AppError(502, "STORAGE_DELETE_FAILED", "Could not delete files, try again") from None
    removed = await session.scalar(
        delete(CareRecipient).where(CareRecipient.id == rid).returning(CareRecipient.id)
    )
    if removed is None:
        raise not_found()
    await session.commit()
    return Response(status_code=204)
