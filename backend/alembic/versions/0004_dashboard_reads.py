"""Индексы чтения кабинета и миниатюра рисунка часов.

Revision ID: 0004_dashboard
Revises: 0003
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0004_dashboard"
down_revision: str | Sequence[str] | None = "0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("clock_tests", sa.Column("thumbnail", sa.Text(), nullable=True))
    op.create_index(
        "ix_clock_tests_recipient_created_id", "clock_tests", ["recipient_id", "created_at", "id"]
    )
    op.create_index(
        "ix_sessions_recipient_kind_finished", "sessions", ["recipient_id", "kind", "finished_at"]
    )
    op.create_index("ix_game_results_recipient_local_day", "game_results", ["recipient_id", "local_day"])
    op.create_index(
        "ix_devices_recipient_active",
        "devices",
        ["recipient_id"],
        postgresql_where=sa.text("revoked_at IS NULL"),
    )
    op.create_index("ix_alerts_recipient_created_id", "alerts", ["recipient_id", "created_at", "id"])
    op.create_index(
        "ix_alerts_recipient_kind_created_id", "alerts", ["recipient_id", "kind", "created_at", "id"]
    )
    op.create_index(
        "ix_alerts_recipient_unread",
        "alerts",
        ["recipient_id", "created_at", "id"],
        postgresql_where=sa.text("acknowledged_at IS NULL AND severity IN ('warning', 'critical')"),
    )
    op.drop_index("ix_alerts_recipient_id_created_at", table_name="alerts")


def downgrade() -> None:
    op.create_index(
        "ix_alerts_recipient_id_created_at", "alerts", ["recipient_id", sa.text("created_at DESC")]
    )
    op.drop_index("ix_alerts_recipient_unread", table_name="alerts")
    op.drop_index("ix_alerts_recipient_kind_created_id", table_name="alerts")
    op.drop_index("ix_alerts_recipient_created_id", table_name="alerts")
    op.drop_index("ix_devices_recipient_active", table_name="devices")
    op.drop_index("ix_game_results_recipient_local_day", table_name="game_results")
    op.drop_index("ix_sessions_recipient_kind_finished", table_name="sessions")
    op.drop_index("ix_clock_tests_recipient_created_id", table_name="clock_tests")
    op.drop_column("clock_tests", "thumbnail")
