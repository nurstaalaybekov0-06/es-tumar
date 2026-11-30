"""Круг заботы: приглашения и участники (ТЗ 6.1 настройки, 10.2–10.3)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel


class InviteOut(BaseModel):
    url: str
    expires_at: datetime


class InviteAccepted(BaseModel):
    recipient_id: uuid.UUID
    display_name: str
    role: Literal["owner", "member"]


class MemberOut(BaseModel):
    user_id: uuid.UUID
    full_name: str | None
    role: Literal["owner", "member"]
    relation: str | None
    created_at: datetime
