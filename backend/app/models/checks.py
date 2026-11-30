"""Сессии, тесты, результаты игр, индекс и норма (ТЗ 8.4–8.6, 9)."""

from __future__ import annotations

import uuid
from datetime import date, datetime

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
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, created_at_col, in_list, recipient_fk, tstz, uuid_pk
from app.models.enums import (
    BASELINE_STATUSES,
    CLOCK_LEVELS,
    EXCLUDED_REASONS,
    GAMES,
    SESSION_KINDS,
    SPEECH_SCORING_METHODS,
    SPEECH_STATUSES,
    SPEECH_TASKS,
)


def _session_fk() -> Mapped[uuid.UUID | None]:
    return mapped_column(UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="SET NULL"))


class ElderSession(Base):
    """Сессия занятия или ежемесячной проверки (таблица `sessions`)."""

    __tablename__ = "sessions"
    __table_args__ = (
        CheckConstraint(in_list("kind", SESSION_KINDS), name="kind"),
        CheckConstraint(in_list("excluded_reason", EXCLUDED_REASONS), name="excluded_reason"),
        Index("ix_sessions_recipient_kind_finished", "recipient_id", "kind", "finished_at"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    recipient_id: Mapped[uuid.UUID] = recipient_fk()
    device_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("devices.id", ondelete="SET NULL")
    )
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    started_at: Mapped[datetime] = created_at_col()
    finished_at: Mapped[datetime | None] = tstz()
    # {"recall_encode":"done","clock":"done","speech":"skipped",...}
    steps: Mapped[dict] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb"), default=dict
    )
    # {"feeling":"good|so_so|bad","slept_well":true,"glasses":true,...}
    context: Mapped[dict] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb"), default=dict
    )
    assisted: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false"), default=False
    )
    support_level: Mapped[str] = mapped_column(Text, nullable=False)  # режим на момент сессии
    excluded_from_index: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false"), default=False
    )
    excluded_reason: Mapped[str | None] = mapped_column(Text)


class ClockTest(Base):
    __tablename__ = "clock_tests"
    __table_args__ = (
        CheckConstraint(in_list("level", CLOCK_LEVELS), name="level"),
        Index("ix_clock_tests_recipient_created_id", "recipient_id", "created_at", "id"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    recipient_id: Mapped[uuid.UUID] = recipient_fk()
    session_id: Mapped[uuid.UUID | None] = _session_fk()
    raw: Mapped[dict] = mapped_column(JSONB, nullable=False)  # формат 8.1.3
    thumbnail: Mapped[str | None] = mapped_column(Text)
    total: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    contour: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    numbers: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    hands: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    level: Mapped[str | None] = mapped_column(Text)  # null при образовании < 5 лет (8.1.8)
    findings: Mapped[list] = mapped_column(JSONB, nullable=False)
    process: Mapped[dict] = mapped_column(JSONB, nullable=False)
    detected: Mapped[dict] = mapped_column(JSONB, nullable=False)
    model_version: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = created_at_col()


class SpeechTest(Base):
    __tablename__ = "speech_tests"
    __table_args__ = (
        CheckConstraint(in_list("task", SPEECH_TASKS), name="task"),
        CheckConstraint(in_list("status", SPEECH_STATUSES), name="status"),
        CheckConstraint("family_count between 0 and 100", name="family_count"),
        CheckConstraint(in_list("scoring_method", SPEECH_SCORING_METHODS), name="scoring_method"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    recipient_id: Mapped[uuid.UUID] = recipient_fk()
    session_id: Mapped[uuid.UUID | None] = _session_fk()
    task: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text("'picture'"), default="picture"
    )
    audio_path: Mapped[str | None] = mapped_column(Text)
    mime: Mapped[str | None] = mapped_column(Text)
    language: Mapped[str] = mapped_column(Text, nullable=False, server_default=text("'ru'"), default="ru")
    duration_s: Mapped[float | None] = mapped_column(REAL)
    status: Mapped[str] = mapped_column(Text, nullable=False)
    transcript: Mapped[str | None] = mapped_column(Text)
    words: Mapped[list | None] = mapped_column(JSONB(none_as_null=True))
    metrics: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))
    info_units: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))
    family_count: Mapped[int | None] = mapped_column(Integer)  # «Назовите животных» на ky (8.21)
    scoring_method: Mapped[str | None] = mapped_column(Text)
    model_versions: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))
    created_at: Mapped[datetime] = created_at_col()


class GameResult(Base):
    __tablename__ = "game_results"
    __table_args__ = (
        CheckConstraint(in_list("game", GAMES), name="game"),
        Index(None, "recipient_id", "game", "local_day"),
        Index("ix_game_results_recipient_local_day", "recipient_id", "local_day"),
        Index(
            "uq_game_results_first_attempt",
            "recipient_id",
            "game",
            "local_day",
            unique=True,
            postgresql_where=text("counts_for_index"),
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    recipient_id: Mapped[uuid.UUID] = recipient_fk()
    session_id: Mapped[uuid.UUID | None] = _session_fk()
    game: Mapped[str] = mapped_column(Text, nullable=False)
    counts_for_index: Mapped[bool] = mapped_column(Boolean, nullable=False)
    metrics: Mapped[dict] = mapped_column(JSONB, nullable=False)
    started_at: Mapped[datetime] = tstz(nullable=False)
    finished_at: Mapped[datetime] = tstz(nullable=False)
    local_day: Mapped[date] = mapped_column(Date, nullable=False)  # день в часовом поясе подопечного
    created_at: Mapped[datetime] = created_at_col()


class IndexSnapshot(Base):
    __tablename__ = "index_snapshots"
    __table_args__ = (UniqueConstraint("recipient_id", "day"),)

    id: Mapped[uuid.UUID] = uuid_pk()
    recipient_id: Mapped[uuid.UUID] = recipient_fk()
    day: Mapped[date] = mapped_column(Date, nullable=False)
    value: Mapped[float | None] = mapped_column(REAL)  # null, если норма не готова
    # {"memory":{"z":-0.8,"label":"slightly_below"},...}
    domains: Mapped[dict] = mapped_column(JSONB, nullable=False)
    metrics_used: Mapped[dict] = mapped_column(JSONB, nullable=False)
    baseline_ready: Mapped[bool] = mapped_column(Boolean, nullable=False)
    created_at: Mapped[datetime] = created_at_col()


class Baseline(Base):
    __tablename__ = "baselines"
    __table_args__ = (CheckConstraint(in_list("status", BASELINE_STATUSES), name="status"),)

    recipient_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("care_recipients.id", ondelete="CASCADE"), primary_key=True
    )
    metric_key: Mapped[str] = mapped_column(Text, primary_key=True)
    mean: Mapped[float] = mapped_column(REAL, nullable=False)
    sd: Mapped[float] = mapped_column(REAL, nullable=False)
    n: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(Text, nullable=False)
    frozen_at: Mapped[datetime | None] = tstz()
