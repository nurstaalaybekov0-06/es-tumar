"""Семья — аккаунт: `GET/PATCH /api/me` (ТЗ 10.2)."""

from __future__ import annotations

from fastapi import APIRouter
from pydantic import TypeAdapter, ValidationError
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert

from app.api.deps import CurrentUser, Session
from app.errors import ErrorResponse
from app.models import Profile, TelegramLink
from app.schemas.account import MAX_NAME_LENGTH, MeOut, MePatch, Name, Phone
from app.security import AuthUser

router = APIRouter(
    tags=["account"],
    responses={
        401: {"model": ErrorResponse, "description": "Требуется вход"},
        429: {"model": ErrorResponse, "description": "Лимит запросов превышен"},
        503: {"model": ErrorResponse, "description": "Проверка входа временно недоступна"},
    },
)

DEFAULT_NAME = "Пользователь"
name_adapter = TypeAdapter(Name)
phone_adapter = TypeAdapter(Phone)


def _name_from(user: AuthUser) -> str:
    email_name = (user.email or "").partition("@")[0]
    for value in (user.metadata.get("full_name"), user.metadata.get("name"), email_name):
        if isinstance(value, str):
            try:
                return name_adapter.validate_python(value.strip()[:MAX_NAME_LENGTH])
            except ValidationError:
                continue
    return DEFAULT_NAME


async def _profile(session: Session, user: AuthUser) -> Profile:
    """Профиль создаётся из JWT при первом обращении (ТЗ 10.2)."""
    profile = await session.get(Profile, user.id)
    if profile is not None:
        return profile
    try:
        phone = phone_adapter.validate_python(user.metadata.get("phone")) or None
    except ValidationError:
        phone = None
    await session.execute(
        insert(Profile)
        .values(id=user.id, full_name=_name_from(user), phone=phone)
        .on_conflict_do_nothing(index_elements=[Profile.id])
    )
    # Отдельный SELECT видит строку, если её параллельно вставил другой запрос.
    return await session.get_one(Profile, user.id)


async def _out(session: Session, profile: Profile, user: AuthUser) -> MeOut:
    linked = await session.scalar(
        select(TelegramLink.user_id).where(TelegramLink.user_id == user.id, TelegramLink.chat_id > 0)
    )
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
    result = await _out(session, await _profile(session, user), user)
    await session.commit()
    return result


@router.patch(
    "/me", response_model=MeOut, responses={422: {"model": ErrorResponse, "description": "Ошибка валидации"}}
)
async def patch_me(body: MePatch, user: CurrentUser, session: Session) -> MeOut:
    profile = await _profile(session, user)
    if "full_name" in body:
        profile.full_name = body["full_name"]
    if "phone" in body:
        profile.phone = body["phone"] or None
    if "locale" in body:
        profile.locale = body["locale"]
    result = await _out(session, profile, user)
    await session.commit()
    return result
