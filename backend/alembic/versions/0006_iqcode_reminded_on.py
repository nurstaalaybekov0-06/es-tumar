"""Когда последний раз напоминали семье про опросник IQCODE (ТЗ 8.7.3, шаг 5: не чаще раза в 7 дней).

Revision ID: 0006_iqcode_reminded_on
Revises: 0005_demo_recipient
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0006_iqcode_reminded_on"
down_revision: str | Sequence[str] | None = "0005_demo_recipient"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("care_recipients", sa.Column("iqcode_reminded_on", sa.Date(), nullable=True))


def downgrade() -> None:
    op.drop_column("care_recipients", "iqcode_reminded_on")
