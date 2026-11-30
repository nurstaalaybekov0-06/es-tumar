"""Одна первая попытка игры за местный день (ТЗ 8.4).

Revision ID: 0003
Revises: 0002
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0003"
down_revision: str | Sequence[str] | None = "0002"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("LOCK TABLE game_results IN SHARE ROW EXCLUSIVE MODE")
    op.execute(
        """
        WITH ranked AS (
            SELECT id, row_number() OVER (
                PARTITION BY recipient_id, game, local_day ORDER BY started_at, created_at, id
            ) = 1 AS first_attempt
            FROM game_results
        )
        UPDATE game_results AS result
        SET counts_for_index = ranked.first_attempt
        FROM ranked
        WHERE result.id = ranked.id AND result.counts_for_index IS DISTINCT FROM ranked.first_attempt
        """
    )
    op.create_index(
        "uq_game_results_first_attempt",
        "game_results",
        ["recipient_id", "game", "local_day"],
        unique=True,
        postgresql_where=sa.text("counts_for_index"),
    )


def downgrade() -> None:
    op.drop_index("uq_game_results_first_attempt", table_name="game_results")
