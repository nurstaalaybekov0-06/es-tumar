"""Повседневные дела: число областей «сам(а)» и потеря самостоятельности (ТЗ 8.15.2)."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass

from app.services.observations import config


@dataclass(frozen=True)
class IadlResult:
    independent_count: int  # областей «Справляется сам(а)» среди применимых
    applicable: int  # без «Не делал(а) и раньше»
    valid: bool


def score_iadl(answers: Mapping[str, str]) -> IadlResult:
    applicable = [a for a in config.IADL_AREAS if answers.get(a) not in (None, config.IADL_NEVER)]
    independent = sum(1 for a in applicable if answers[a] == config.IADL_SELF)
    return IadlResult(independent_count=independent, applicable=len(applicable), valid=bool(applicable))


def iadl_flags(answers: Mapping[str, str], previous: Mapping[str, str] | None) -> list[str]:
    """`iadl_loss:<область>`: раньше «сам(а)», теперь «с помощью» или хуже.

    Без прошлого опросника потерь нет.
    """
    if previous is None:
        return []
    return [
        f"iadl_loss:{area}"
        for area in config.IADL_AREAS
        if previous.get(area) == config.IADL_SELF
        and answers.get(area) not in (None, config.IADL_SELF, config.IADL_NEVER)
    ]
