"""Датчик падений на телефоне: доступен, недоступен или нет разрешения (ТЗ 8.9.3, задача 5.3).

Семья видит «датчик недоступен на этом телефоне». Значение присылает телефон в heartbeat.

Revision ID: 0008_device_fall_sensor
Revises: 0007_telegram_start_message
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0008_device_fall_sensor"
down_revision: str | Sequence[str] | None = "0007_telegram_start_message"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("devices", sa.Column("fall_sensor", sa.Text(), nullable=True))
    op.create_check_constraint(
        op.f("ck_devices_fall_sensor"),
        "devices",
        "fall_sensor in ('available','unavailable','no_permission')",
    )


def downgrade() -> None:
    op.drop_constraint(op.f("ck_devices_fall_sensor"), "devices", type_="check")
    op.drop_column("devices", "fall_sensor")
