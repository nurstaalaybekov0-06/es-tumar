"""Напоминания и их события (ТЗ 8.7, 9)."""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, created_at_col, in_list, recipient_fk, tstz, uuid_pk
from app.models.enums import CONFIRMED_BY, REMINDER_EVENT_STATUSES, REMINDER_KINDS


class Reminder(Base):
    __tablename__ = "reminders"
    __table_args__ = (
        CheckConstraint(in_list("kind", REMINDER_KINDS), name="kind"),
        CheckConstraint("escalate_after_min between 10 and 180", name="escalate_after_min"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    recipient_id: Mapped[uuid.UUID] = recipient_fk()
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    dose_note: Mapped[str | None] = mapped_column(Text)
    # [{"name":"Амлодипин","dose":"5 мг"}], только для medication
    drugs: Mapped[list] = mapped_column(
        JSONB, nullable=False, server_default=text("'[]'::jsonb"), default=list
    )
    times: Mapped[list[str]] = mapped_column(ARRAY(Text), nullable=False)  # ['08:00','20:00']
    days_of_week: Mapped[list[int]] = mapped_column(  # ISO: 1 = пн
        ARRAY(SmallInteger),
        nullable=False,
        server_default=text("'{1,2,3,4,5,6,7}'"),
        default=lambda: [1, 2, 3, 4, 5, 6, 7],
    )
    photo_path: Mapped[str | None] = mapped_column(Text)
    voice_note_path: Mapped[str | None] = mapped_column(Text)
    requires_confirmation: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("true"), default=True
    )
    escalate_after_min: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default=text("30"), default=30
    )
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("true"), default=True)
    created_by: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    created_at: Mapped[datetime] = created_at_col()
    updated_at: Mapped[datetime] = created_at_col()


class ReminderEvent(Base):
    __tablename__ = "reminder_events"
    __table_args__ = (
        CheckConstraint(in_list("status", REMINDER_EVENT_STATUSES), name="status"),
        CheckConstraint(in_list("confirmed_by", CONFIRMED_BY), name="confirmed_by"),
        UniqueConstraint("reminder_id", "scheduled_for"),
        Index(None, "recipient_id", "scheduled_for"),
        Index(None, "status", "scheduled_for"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    reminder_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("reminders.id", ondelete="CASCADE"), nullable=False
    )
    recipient_id: Mapped[uuid.UUID] = recipient_fk()
    scheduled_for: Mapped[datetime] = tstz(nullable=False)
    status: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text("'pending'"), default="pending"
    )
    notified_at: Mapped[datetime | None] = tstz()
    snoozed_until: Mapped[datetime | None] = tstz()
    confirmed_at: Mapped[datetime | None] = tstz()
    confirmed_by: Mapped[str | None] = mapped_column(Text)
    escalated_at: Mapped[datetime | None] = tstz()
