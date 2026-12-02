"""Тревоги, геоточки, Telegram, ссылки для врача (ТЗ 9)."""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import REAL, BigInteger, CheckConstraint, Index, Integer, Text, text
from sqlalchemy.dialects.postgresql import DOUBLE_PRECISION, JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, created_at_col, in_list, recipient_fk, tstz, uuid_pk
from app.models.enums import ALERT_KINDS, ALERT_SEVERITIES, DOCTOR_SHARE_PERIODS


class Alert(Base):
    __tablename__ = "alerts"
    __table_args__ = (
        CheckConstraint(in_list("kind", ALERT_KINDS), name="kind"),
        CheckConstraint(in_list("severity", ALERT_SEVERITIES), name="severity"),
        Index("ix_alerts_recipient_created_id", "recipient_id", "created_at", "id"),
        Index("ix_alerts_recipient_kind_created_id", "recipient_id", "kind", "created_at", "id"),
        Index(
            "ix_alerts_recipient_unread",
            "recipient_id",
            "created_at",
            "id",
            postgresql_where=text("acknowledged_at IS NULL AND severity IN ('warning', 'critical')"),
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    recipient_id: Mapped[uuid.UUID] = recipient_fk()
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    severity: Mapped[str] = mapped_column(Text, nullable=False)
    # lat/lng/accuracy/reminder_event_id/response/...
    payload: Mapped[dict] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb"), default=dict
    )
    created_at: Mapped[datetime] = created_at_col()
    acknowledged_at: Mapped[datetime | None] = tstz()
    acknowledged_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    telegram_sent_at: Mapped[datetime | None] = tstz()


class LocationPing(Base):
    __tablename__ = "location_pings"
    __table_args__ = (
        Index("ix_location_pings_recipient_id_created_at", "recipient_id", text("created_at DESC")),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)  # bigserial
    recipient_id: Mapped[uuid.UUID] = recipient_fk()
    lat: Mapped[float] = mapped_column(DOUBLE_PRECISION, nullable=False)
    lng: Mapped[float] = mapped_column(DOUBLE_PRECISION, nullable=False)
    accuracy_m: Mapped[float | None] = mapped_column(REAL)
    created_at: Mapped[datetime] = created_at_col()


class TelegramLink(Base):
    __tablename__ = "telegram_links"

    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    chat_id: Mapped[int] = mapped_column(BigInteger, nullable=False, unique=True)
    username: Mapped[str | None] = mapped_column(Text)
    linked_at: Mapped[datetime] = created_at_col()
    start_message_id: Mapped[int | None] = mapped_column(BigInteger)


class TelegramLinkToken(Base):
    __tablename__ = "telegram_link_tokens"

    token_hash: Mapped[str] = mapped_column(Text, primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    expires_at: Mapped[datetime] = tstz(nullable=False)
    used_at: Mapped[datetime | None] = tstz()


class DoctorShare(Base):
    __tablename__ = "doctor_shares"
    __table_args__ = (
        CheckConstraint(f"period_days in ({','.join(map(str, DOCTOR_SHARE_PERIODS))})", name="period_days"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    recipient_id: Mapped[uuid.UUID] = recipient_fk()
    token_hash: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    created_by: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    period_days: Mapped[int] = mapped_column(Integer, nullable=False, server_default=text("90"), default=90)
    expires_at: Mapped[datetime] = tstz(nullable=False)
    revoked_at: Mapped[datetime | None] = tstz()
    last_viewed_at: Mapped[datetime | None] = tstz()
    created_at: Mapped[datetime] = created_at_col()
