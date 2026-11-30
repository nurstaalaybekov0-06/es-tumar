"""Безопасная идентификация демо-подопечного при повторном запуске сидера.

Revision ID: 0005_demo_recipient
Revises: 0004_dashboard
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0005_demo_recipient"
down_revision: str | Sequence[str] | None = "0004_dashboard"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "care_recipients", sa.Column("is_demo", sa.Boolean(), nullable=False, server_default=sa.false())
    )
    op.create_index(
        "uq_demo_recipient_per_creator",
        "care_recipients",
        ["created_by"],
        unique=True,
        postgresql_where=sa.text("is_demo"),
    )


def downgrade() -> None:
    op.drop_index("uq_demo_recipient_per_creator", table_name="care_recipients")
    op.drop_column("care_recipients", "is_demo")
