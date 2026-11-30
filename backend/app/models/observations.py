"""Опросники и дневник наблюдений семьи (ТЗ 8.15, 8.23, 9)."""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import REAL, Boolean, CheckConstraint, ForeignKey, Index, Text, text
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, created_at_col, in_list, recipient_fk, tstz, uuid_pk
from app.models.enums import JOURNAL_KINDS, QUESTIONNAIRE_KINDS, RESPONDENTS


class Questionnaire(Base):
    __tablename__ = "questionnaires"
    __table_args__ = (
        CheckConstraint(in_list("kind", QUESTIONNAIRE_KINDS), name="kind"),
        CheckConstraint(in_list("respondent", RESPONDENTS), name="respondent"),
        Index(
            "ix_questionnaires_recipient_id_kind_created_at", "recipient_id", "kind", text("created_at DESC")
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    recipient_id: Mapped[uuid.UUID] = recipient_fk()
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    respondent: Mapped[str] = mapped_column(Text, nullable=False)
    answered_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))  # user_id родственника
    session_id: Mapped[uuid.UUID | None] = mapped_column(  # для gds15
        UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="SET NULL")
    )
    answers: Mapped[dict] = mapped_column(JSONB, nullable=False)  # {"1":4,"2":3,...}; "dk" = не знаю
    score: Mapped[float | None] = mapped_column(REAL)  # iqcode: среднее; iadl: independent_count; gds: сумма
    valid: Mapped[bool] = mapped_column(Boolean, nullable=False)
    # ["iqcode_threshold","iqcode_rise","iadl_loss:money",...]
    flags: Mapped[list] = mapped_column(
        JSONB, nullable=False, server_default=text("'[]'::jsonb"), default=list
    )
    created_at: Mapped[datetime] = created_at_col()


class JournalEntry(Base):
    __tablename__ = "journal_entries"
    __table_args__ = (
        CheckConstraint(in_list("kind", JOURNAL_KINDS), name="kind"),
        CheckConstraint("char_length(note) <= 500", name="note_length"),
        Index("ix_journal_entries_recipient_id_occurred_at", "recipient_id", text("occurred_at DESC")),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    recipient_id: Mapped[uuid.UUID] = recipient_fk()
    author: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    occurred_at: Mapped[datetime] = tstz(nullable=False)
    note: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = created_at_col()
