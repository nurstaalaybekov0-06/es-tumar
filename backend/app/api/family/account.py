"""Семья — аккаунт: `GET/PATCH /api/me` (ТЗ 10.2)."""

from __future__ import annotations

from fastapi import APIRouter
from sqlalchemy import select

from app.api.deps import CurrentUser, Session
from app.models import Profile, TelegramLink
from app.schemas.account import MeOut, MePatch
from app.security import AuthUser

router = APIRouter(tags=["account"])

DEFAULT_NAME = "Пользователь"


def _name_from(user: AuthUser) -> str:
    for key in ("full_name", "name"):
        value = user.metadata.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()[:120]
    if user.email:
        return user.email.split("@", 1)[0][:120] or DEFAULT_NAME
    return DEFAULT_NAME


async def _profile(session: Session, user: AuthUser) -> Profile:
    """Профиль создаётся из JWT при первом обращении (ТЗ 10.2)."""
    profile = await session.get(Profile, user.id)
    if profile is None:
        phone = user.metadata.get("phone")
        profile = Profile(
            id=user.id,
            full_name=_name_from(user),
            phone=phone.strip()[:32] if isinstance(phone, str) and phone.strip() else None,
        )
        session.add(profile)
        await session.commit()
        await session.refresh(profile)
    return profile


async def _out(session: Session, profile: Profile, user: AuthUser) -> MeOut:
    linked = await session.scalar(select(TelegramLink.user_id).where(TelegramLink.user_id == user.id))
    return MeOut(
        id=profile.id,
        full_name=profile.full_name,
        phone=profile.phone,
        locale=profile.locale,  # type: ignore[arg-type]
        email=user.email,
        telegram_linked=linked is not None,
    )


@router.get("/me", response_model=MeOut)
async def get_me(user: CurrentUser, session: Session) -> MeOut:
    return await _out(session, await _profile(session, user), user)


@router.patch("/me", response_model=MeOut)
async def patch_me(body: MePatch, user: CurrentUser, session: Session) -> MeOut:
    profile = await _profile(session, user)
    data = body.model_dump(exclude_unset=True)
    if "full_name" in data and data["full_name"] is not None:
        profile.full_name = data["full_name"]
    if "phone" in data:
        profile.phone = data["phone"] or None
    if "locale" in data and data["locale"] is not None:
        profile.locale = data["locale"]
    await session.commit()
    await session.refresh(profile)
    return await _out(session, profile, user)
