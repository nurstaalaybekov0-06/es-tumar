"""Short IQCODE: среднее по отвеченным пунктам, валидность и флаги (ТЗ 8.15.1)."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from fractions import Fraction

from app.services.observations import config


@dataclass(frozen=True)
class IqcodeResult:
    score: float | None  # None, если опросник не валиден
    valid: bool
    answered: int
    worse: tuple[str, ...]  # пункты с ответом 4–5, по порядку
    exact: Fraction | None = None  # точное среднее: сравнение роста без ошибок округления


def score_iqcode(answers: Mapping[str, int | str]) -> IqcodeResult:
    values = [answers[k] for k in config.IQCODE_ITEMS if isinstance(answers.get(k), int)]
    worse = tuple(
        k
        for k in config.IQCODE_ITEMS
        if isinstance(answers.get(k), int) and int(answers[k]) >= config.IQCODE_WORSE_MIN
    )
    answered = len(values)
    if answered < config.IQCODE_MIN_ANSWERED:
        return IqcodeResult(score=None, valid=False, answered=answered, worse=worse)
    exact = Fraction(sum(int(v) for v in values), answered)
    return IqcodeResult(score=float(exact), valid=True, answered=answered, worse=worse, exact=exact)


def iqcode_flags(result: IqcodeResult, previous: IqcodeResult | None) -> list[str]:
    """`iqcode_threshold` — score ≥ 3.31.

    `iqcode_rise` — рост ≥ 0.25 к прошлому опроснику того же родственника.
    """
    if not result.valid or result.exact is None:
        return []
    flags = []
    if result.exact >= Fraction(str(config.IQCODE_THRESHOLD)):
        flags.append("iqcode_threshold")
    if (
        previous is not None
        and previous.exact is not None
        and result.exact - previous.exact >= Fraction(str(config.IQCODE_RISE))
    ):
        flags.append("iqcode_rise")
    return flags
