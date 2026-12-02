"""Подопечные, круг заботы, приглашения, привязка устройств, родные (ТЗ 9)."""

from __future__ import annotations

import uuid
from datetime import date, datetime, time

from sqlalchemy import (
    REAL,
    Boolean,
    CheckConstraint,
    Date,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    Text,
    Time,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, CHAR, DOUBLE_PRECISION, JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, created_at_col, in_list, recipient_fk, tstz, uuid_pk
from app.models.enums import (
    CIRCLE_ROLES,
    FALL_SENSORS,
    GENDERS,
    GEOFENCE_STATES,
    LOCALES,
    SIGNAL_LEVELS,
    SUPPORT_LEVELS,
)


class Profile(Base):
    __tablename__ = "profiles"
    __table_args__ = (CheckConstraint(in_list("locale", LOCALES), name="locale"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)  # = auth.users.id
    full_name: Mapped[str] = mapped_column(Text, nullable=False)
    phone: Mapped[str | None] = mapped_column(Text)
    locale: Mapped[str] = mapped_column(Text, nullable=False, server_default=text("'ru'"), default="ru")
    created_at: Mapped[datetime] = created_at_col()


class CareRecipient(Base):
    __tablename__ = "care_recipients"
    __table_args__ = (
        CheckConstraint("birth_year between 1900 and 2010", name="birth_year"),
        CheckConstraint(in_list("grammatical_gender", GENDERS), name="grammatical_gender"),
        CheckConstraint(in_list("locale", LOCALES), name="locale"),
        CheckConstraint("safe_zone_radius_m between 100 and 5000", name="safe_zone_radius_m"),
        CheckConstraint(in_list("geofence_state", GEOFENCE_STATES), name="geofence_state"),
        CheckConstraint(in_list("support_level", SUPPORT_LEVELS), name="support_level"),
        CheckConstraint("education_years between 0 and 30", name="education_years"),
        CheckConstraint(in_list("signal_level", SIGNAL_LEVELS), name="signal_level"),
        Index("uq_demo_recipient_per_creator", "created_by", unique=True, postgresql_where=text("is_demo")),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    is_demo: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("false"))
    display_name: Mapped[str] = mapped_column(Text, nullable=False)
    full_name: Mapped[str] = mapped_column(Text, nullable=False)
    birth_year: Mapped[int | None] = mapped_column(Integer)
    grammatical_gender: Mapped[str | None] = mapped_column(Text)
    locale: Mapped[str] = mapped_column(Text, nullable=False, server_default=text("'ky'"), default="ky")
    timezone: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text("'Asia/Bishkek'"), default="Asia/Bishkek"
    )
    home_address: Mapped[str | None] = mapped_column(Text)
    home_lat: Mapped[float | None] = mapped_column(DOUBLE_PRECISION)
    home_lng: Mapped[float | None] = mapped_column(DOUBLE_PRECISION)
    safe_zone_radius_m: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default=text("500"), default=500
    )
    safe_zone_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false"), default=False
    )
    geofence_state: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text("'unknown'"), default="unknown"
    )
    geofence_state_changed_at: Mapped[datetime | None] = tstz()
    outside_candidate_since: Mapped[datetime | None] = tstz()
    outside_candidate_count: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default=text("0"), default=0
    )
    fall_detection_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false"), default=False
    )
    support_level: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text("'independent'"), default="independent"
    )
    support_level_changed_at: Mapped[datetime | None] = tstz()
    education_years: Mapped[int | None] = mapped_column(SmallInteger)
    reads_writes: Mapped[bool | None] = mapped_column(Boolean)
    wears_glasses: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false"), default=False
    )
    hearing_aid: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false"), default=False
    )
    show_results_to_elder: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false"), default=False
    )
    checkin_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false"), default=False
    )
    checkin_deadline: Mapped[time] = mapped_column(
        Time, nullable=False, server_default=text("'11:00'"), default=time(11, 0)
    )
    last_checkin_at: Mapped[datetime | None] = tstz()
    checkin_alerted_on: Mapped[date | None] = mapped_column(Date)
    acute_window_until: Mapped[date | None] = mapped_column(Date)  # окно острого состояния (8.24.4)
    # Пересборка личной нормы (ТЗ 8.6.3): данные до этого момента в норму не идут (QUESTION-8).
    baseline_reset_at: Mapped[datetime | None] = tstz()
    signal_level: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text("'watch'"), default="watch"
    )
    signals: Mapped[dict] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb"), default=dict
    )
    home_checklist: Mapped[dict] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb"), default=dict
    )
    os_setup: Mapped[dict] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb"), default=dict
    )
    last_seen_at: Mapped[datetime | None] = tstz()
    last_lat: Mapped[float | None] = mapped_column(DOUBLE_PRECISION)
    last_lng: Mapped[float | None] = mapped_column(DOUBLE_PRECISION)
    last_accuracy_m: Mapped[float | None] = mapped_column(REAL)
    last_location_at: Mapped[datetime | None] = tstz()
    test_requested_at: Mapped[datetime | None] = tstz()
    last_daily_job_on: Mapped[date | None] = mapped_column(Date)
    last_weekly_summary_on: Mapped[date | None] = mapped_column(Date)
    iqcode_reminded_on: Mapped[date | None] = mapped_column(Date)  # не чаще раза в 7 дней (8.7.3)
    consent_at: Mapped[datetime] = tstz(nullable=False)
    consent_by: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    device_consent_at: Mapped[datetime | None] = tstz()
    created_by: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    created_at: Mapped[datetime] = created_at_col()


class CareCircleMember(Base):
    __tablename__ = "care_circle_members"
    __table_args__ = (CheckConstraint(in_list("role", CIRCLE_ROLES), name="role"),)

    recipient_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("care_recipients.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    role: Mapped[str] = mapped_column(Text, nullable=False)
    relation: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = created_at_col()


class Invite(Base):
    __tablename__ = "invites"

    id: Mapped[uuid.UUID] = uuid_pk()
    recipient_id: Mapped[uuid.UUID] = recipient_fk()
    token_hash: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    created_by: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    expires_at: Mapped[datetime] = tstz(nullable=False)
    used_at: Mapped[datetime | None] = tstz()
    used_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))


class PairingCode(Base):
    __tablename__ = "pairing_codes"
    # Код уникален только среди неиспользованных (ТЗ 9).
    __table_args__ = (
        Index("pairing_codes_active_code", "code", unique=True, postgresql_where=text("used_at is null")),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    recipient_id: Mapped[uuid.UUID] = recipient_fk()
    code: Mapped[str] = mapped_column(CHAR(6), nullable=False)
    created_by: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    expires_at: Mapped[datetime] = tstz(nullable=False)
    used_at: Mapped[datetime | None] = tstz()


class Device(Base):
    __tablename__ = "devices"
    __table_args__ = (
        Index("ix_devices_recipient_active", "recipient_id", postgresql_where=text("revoked_at IS NULL")),
        CheckConstraint(in_list("fall_sensor", FALL_SENSORS), name="fall_sensor"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    recipient_id: Mapped[uuid.UUID] = recipient_fk()
    token_hash: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    label: Mapped[str | None] = mapped_column(Text)
    user_agent: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = created_at_col()
    last_seen_at: Mapped[datetime | None] = tstz()
    revoked_at: Mapped[datetime | None] = tstz()
    fall_sensor: Mapped[str | None] = mapped_column(Text)  # сообщает телефон в heartbeat


class PushSubscription(Base):
    __tablename__ = "push_subscriptions"

    id: Mapped[uuid.UUID] = uuid_pk()
    device_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("devices.id", ondelete="CASCADE"), nullable=False
    )
    endpoint: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    p256dh: Mapped[str] = mapped_column(Text, nullable=False)
    auth: Mapped[str] = mapped_column(Text, nullable=False)
    failed_count: Mapped[int] = mapped_column(Integer, nullable=False, server_default=text("0"), default=0)
    created_at: Mapped[datetime] = created_at_col()


class Relative(Base):
    __tablename__ = "relatives"

    id: Mapped[uuid.UUID] = uuid_pk()
    recipient_id: Mapped[uuid.UUID] = recipient_fk()
    name: Mapped[str] = mapped_column(Text, nullable=False)
    relation: Mapped[str] = mapped_column(Text, nullable=False)
    phone: Mapped[str | None] = mapped_column(Text)
    is_emergency: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false"), default=False
    )
    note: Mapped[str | None] = mapped_column(Text)  # «что сказать» пожилому
    photo_paths: Mapped[list[str]] = mapped_column(
        ARRAY(Text), nullable=False, server_default=text("'{}'"), default=list
    )
    avatar_path: Mapped[str | None] = mapped_column(Text)
    # [[128 float], ...]; дескриптор i соответствует photo_paths[i]
    face_descriptors: Mapped[list] = mapped_column(
        JSONB, nullable=False, server_default=text("'[]'::jsonb"), default=list
    )
    voice_note_path: Mapped[str | None] = mapped_column(Text)
    consent_confirmed: Mapped[bool] = mapped_column(Boolean, nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, server_default=text("0"), default=0)
    created_by: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    created_at: Mapped[datetime] = created_at_col()
    updated_at: Mapped[datetime] = created_at_col()
