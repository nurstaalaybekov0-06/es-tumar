"""Карточка «Если я потерялся», сообщения семьи, альбом, сэмплы цифр (ТЗ 8.17, 8.18, 9)."""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import (
    REAL,
    BigInteger,
    Boolean,
    CheckConstraint,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    Text,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, DOUBLE_PRECISION, JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, created_at_col, in_list, recipient_fk, tstz, uuid_pk
from app.models.enums import ID_CARD_SCAN_KINDS, MESSAGE_KINDS


class IdCard(Base):
    __tablename__ = "id_cards"

    id: Mapped[uuid.UUID] = uuid_pk()
    recipient_id: Mapped[uuid.UUID] = recipient_fk()
    # Исключение из правила «только хеши»: токен напечатан на карточке, а PDF нужно уметь скачать повторно;
    # утечка даёт лишь возможность отправить ложное «нашли», что ограничено rate limit (ТЗ 9).
    token: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    shown_name: Mapped[str] = mapped_column(Text, nullable=False)
    phone_relative_ids: Mapped[list[uuid.UUID]] = mapped_column(ARRAY(UUID(as_uuid=True)), nullable=False)
    show_memory_line: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false"), default=False
    )
    show_address: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false"), default=False
    )
    created_by: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    created_at: Mapped[datetime] = created_at_col()
    revoked_at: Mapped[datetime | None] = tstz()
    last_scanned_at: Mapped[datetime | None] = tstz()


class IdCardScan(Base):
    __tablename__ = "id_card_scans"
    __table_args__ = (
        CheckConstraint(in_list("kind", ID_CARD_SCAN_KINDS), name="kind"),
        CheckConstraint("char_length(message) <= 300", name="message_length"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)  # bigserial
    card_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("id_cards.id", ondelete="CASCADE"), nullable=False
    )
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    lat: Mapped[float | None] = mapped_column(DOUBLE_PRECISION)
    lng: Mapped[float | None] = mapped_column(DOUBLE_PRECISION)
    accuracy_m: Mapped[float | None] = mapped_column(REAL)
    finder_phone: Mapped[str | None] = mapped_column(Text)
    message: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = created_at_col()


class FamilyMessage(Base):
    __tablename__ = "family_messages"
    __table_args__ = (
        CheckConstraint(in_list("kind", MESSAGE_KINDS), name="kind"),
        CheckConstraint("char_length(text) <= 300", name="text_length"),  # day_note ≤ 140 проверяется в API
        Index("ix_family_messages_recipient_id_show_from", "recipient_id", text("show_from DESC")),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    recipient_id: Mapped[uuid.UUID] = recipient_fk()
    author: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    text: Mapped[str | None] = mapped_column(Text)
    voice_path: Mapped[str | None] = mapped_column(Text)
    photo_path: Mapped[str | None] = mapped_column(Text)
    show_from: Mapped[datetime] = created_at_col()
    show_until: Mapped[datetime | None] = tstz()  # null = без срока (для открыток)
    played_at: Mapped[datetime | None] = tstz()
    created_at: Mapped[datetime] = created_at_col()


class AlbumItem(Base):
    __tablename__ = "album_items"
    __table_args__ = (CheckConstraint("char_length(caption) <= 200", name="caption_length"),)

    id: Mapped[uuid.UUID] = uuid_pk()
    recipient_id: Mapped[uuid.UUID] = recipient_fk()
    photo_path: Mapped[str] = mapped_column(Text, nullable=False)
    caption: Mapped[str | None] = mapped_column(Text)
    year: Mapped[int | None] = mapped_column(SmallInteger)
    voice_path: Mapped[str | None] = mapped_column(Text)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, server_default=text("0"), default=0)
    created_by: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    created_at: Mapped[datetime] = created_at_col()


class DigitSample(Base):
    """Сэмплы нарисованных цифр, только для DEV_TOOLS."""

    __tablename__ = "digit_samples"
    __table_args__ = (CheckConstraint("label between 0 and 9", name="label"),)

    id: Mapped[uuid.UUID] = uuid_pk()
    label: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    strokes: Mapped[list] = mapped_column(JSONB, nullable=False)
    author: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = created_at_col()
