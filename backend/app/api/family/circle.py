"""Семья — круг заботы: приглашения и участники (ТЗ 6.1, 10.2–10.3)."""

from __future__ import annotations

import re
import uuid
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Request, Response
from sqlalchemy import select

from app.api.deps import CurrentUser, Member, Owner, Session
from app.api.family.account import _profile
from app.errors import AppError, not_found
from app.models import CareCircleMember, CareRecipient, Invite, Profile
from app.schemas.circle import InviteAccepted, InviteOut, MemberOut
from app.security import hash_token, new_token

router = APIRouter(tags=["circle"])

INVITE_TTL = timedelta(days=7)  # ТЗ 6.1: ссылка-приглашение живёт 7 дней
INVITE_TOKEN_PATTERN = re.compile(r"[A-Za-z0-9_-]{43}")  # token_urlsafe(32) без padding


def _invalid_invite() -> AppError:
    return AppError(400, "INVITE_INVALID", "The invitation is expired or already used. Ask for a new link")


@router.post("/recipients/{rid}/invites", response_model=InviteOut, status_code=201)
async def create_invite(
    rid: uuid.UUID, owner: Owner, request: Request, response: Response, session: Session
) -> InviteOut:
    """Пригласить родственника в круг — только владелец; в БД хранится только SHA-256 токена (ТЗ 4.1)."""
    recipient_id = await session.scalar(
        select(CareRecipient.id).where(CareRecipient.id == rid).with_for_update(read=True, key_share=True)
    )
    if recipient_id is None:
        raise not_found()

    token = new_token()
    expires_at = datetime.now(UTC) + INVITE_TTL
    session.add(
        Invite(
            recipient_id=rid, token_hash=hash_token(token), created_by=owner.user_id, expires_at=expires_at
        )
    )
    await session.commit()
    response.headers["Cache-Control"] = "no-store"
    base = request.app.state.settings.PUBLIC_FRONTEND_URL.rstrip("/")
    return InviteOut(url=f"{base}/invite/{token}", expires_at=expires_at)


@router.post("/invites/{token}/accept/", response_model=InviteAccepted, include_in_schema=False)
@router.post("/invites/{token}/accept", response_model=InviteAccepted)
async def accept_invite(
    token: str, user: CurrentUser, response: Response, session: Session
) -> InviteAccepted:
    """Вступить в круг. Повторное вступление того же человека — без ошибки и без второго участника."""
    if INVITE_TOKEN_PATTERN.fullmatch(token) is None:
        raise _invalid_invite()

    token_hash = hash_token(token)
    recipient = await session.scalar(
        select(CareRecipient)
        .join(Invite, Invite.recipient_id == CareRecipient.id)
        .where(Invite.token_hash == token_hash)
        .with_for_update(of=CareRecipient, key_share=True)
    )
    if recipient is None:
        raise _invalid_invite()

    # Блокировка подопечного сериализует вступления по одной и по разным ссылкам.
    # После ожидания читаем состояние приглашения и членства отдельными запросами.
    invite = await session.scalar(select(Invite).where(Invite.token_hash == token_hash))
    now = datetime.now(UTC)
    if (
        invite is None
        or invite.expires_at <= now
        or (invite.used_at is not None and invite.used_by != user.id)
    ):
        raise _invalid_invite()

    existing = await session.get(CareCircleMember, (recipient.id, user.id))
    if existing is None:
        if invite.used_at is not None:
            raise _invalid_invite()  # Удалённый участник не может вернуться по использованной ссылке.
        invite.used_at = now
        invite.used_by = user.id
        session.add(CareCircleMember(recipient_id=recipient.id, user_id=user.id, role="member"))

    await _profile(session, user)
    await session.commit()
    response.headers["Cache-Control"] = "no-store"
    return InviteAccepted(
        recipient_id=recipient.id,
        display_name=recipient.display_name,
        role=existing.role if existing else "member",
    )  # type: ignore[arg-type]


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
    target = await session.scalar(
        select(CareCircleMember)
        .where(CareCircleMember.recipient_id == rid, CareCircleMember.user_id == user_id)
        .with_for_update()
    )
    if target is None:
        raise not_found()
    if target.role == "owner":
        raise AppError(400, "CANNOT_REMOVE_OWNER", "A circle owner cannot be removed")
    await session.delete(target)
    await session.commit()
    return Response(status_code=204)
