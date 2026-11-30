"""Семья — круг заботы: приглашения и участники (ТЗ 6.1, 10.2–10.3)."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Request, Response
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError

from app.api.deps import CurrentUser, Member, Owner, Session
from app.errors import AppError, not_found
from app.models import CareCircleMember, CareRecipient, Invite, Profile
from app.schemas.circle import InviteAccepted, InviteOut, MemberOut
from app.security import hash_token, new_token

router = APIRouter(tags=["circle"])

INVITE_TTL = timedelta(days=7)  # ТЗ 6.1: ссылка-приглашение живёт 7 дней


def _invalid_invite() -> AppError:
    return AppError(400, "INVITE_INVALID", "The invitation is expired or already used. Ask for a new link")


@router.post("/recipients/{rid}/invites", response_model=InviteOut, status_code=201)
async def create_invite(rid: uuid.UUID, owner: Owner, request: Request, session: Session) -> InviteOut:
    """Пригласить родственника в круг — только владелец; в БД хранится только SHA-256 токена (ТЗ 4.1)."""
    token = new_token()
    expires_at = datetime.now(UTC) + INVITE_TTL
    session.add(
        Invite(
            recipient_id=rid, token_hash=hash_token(token), created_by=owner.user_id, expires_at=expires_at
        )
    )
    await session.commit()
    base = request.app.state.settings.PUBLIC_FRONTEND_URL.rstrip("/")
    return InviteOut(url=f"{base}/invite/{token}", expires_at=expires_at)


@router.post("/invites/{token}/accept", response_model=InviteAccepted)
async def accept_invite(token: str, user: CurrentUser, session: Session) -> InviteAccepted:
    """Вступить в круг. Повторное вступление того же человека — без ошибки и без второго участника."""
    invite = await session.scalar(select(Invite).where(Invite.token_hash == hash_token(token)))
    if invite is None:
        raise _invalid_invite()
    recipient = await session.get(CareRecipient, invite.recipient_id)
    if recipient is None:
        raise _invalid_invite()
    existing = await session.scalar(
        select(CareCircleMember).where(
            CareCircleMember.recipient_id == invite.recipient_id, CareCircleMember.user_id == user.id
        )
    )
    if existing is not None:
        return InviteAccepted(
            recipient_id=recipient.id, display_name=recipient.display_name, role=existing.role
        )  # type: ignore[arg-type]

    now = datetime.now(UTC)
    claimed = await session.execute(
        update(Invite)
        .where(Invite.id == invite.id, Invite.used_at.is_(None), Invite.expires_at > now)
        .values(used_at=now, used_by=user.id)
        .returning(Invite.id)
    )
    if claimed.scalar_one_or_none() is None:
        await session.rollback()
        raise _invalid_invite()
    session.add(CareCircleMember(recipient_id=invite.recipient_id, user_id=user.id, role="member"))
    try:
        await session.commit()
    except IntegrityError:  # параллельное вступление того же человека
        await session.rollback()
    return InviteAccepted(recipient_id=recipient.id, display_name=recipient.display_name, role="member")


@router.get("/recipients/{rid}/members", response_model=list[MemberOut])
async def list_members(rid: uuid.UUID, member: Member, session: Session) -> list[MemberOut]:
    rows = await session.execute(
        select(CareCircleMember, Profile.full_name)
        .outerjoin(Profile, Profile.id == CareCircleMember.user_id)
        .where(CareCircleMember.recipient_id == rid)
        .order_by(CareCircleMember.created_at)
    )
    return [
        MemberOut(
            user_id=m.user_id,
            full_name=full_name,
            role=m.role,  # type: ignore[arg-type]
            relation=m.relation,
            created_at=m.created_at,
        )
        for m, full_name in rows
    ]


@router.delete("/recipients/{rid}/members/{user_id}", status_code=204, response_class=Response)
async def remove_member(rid: uuid.UUID, user_id: uuid.UUID, owner: Owner, session: Session) -> Response:
    """Удалить участника — только владелец; владелец не может удалить сам себя."""
    if user_id == owner.user_id:
        raise AppError(400, "CANNOT_REMOVE_OWNER", "The owner cannot leave their own circle")
    target = await session.scalar(
        select(CareCircleMember).where(
            CareCircleMember.recipient_id == rid, CareCircleMember.user_id == user_id
        )
    )
    if target is None:
        raise not_found()
    await session.delete(target)
    await session.commit()
    return Response(status_code=204)
