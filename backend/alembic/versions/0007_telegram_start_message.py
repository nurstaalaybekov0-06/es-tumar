"""Сообщение привязки для защиты от повторной доставки команд из предыдущей привязки.

Revision ID: 0007_telegram_start_message
Revises: 0006_iqcode_reminded_on
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0007_telegram_start_message"
down_revision: str | Sequence[str] | None = "0006_iqcode_reminded_on"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("telegram_links", sa.Column("start_message_id", sa.BigInteger(), nullable=True))


def downgrade() -> None:
    op.drop_column("telegram_links", "start_message_id")
