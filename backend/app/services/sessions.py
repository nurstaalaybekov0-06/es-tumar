"""Правила сессий и результатов (ТЗ 8.4–8.5, 8.16, 8.22, 8.24.4).

Чистые функции: текущее время и день передаются аргументами.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
from zoneinfo import ZoneInfo


@dataclass(frozen=True)
class SessionDecision:
    allowed: bool
    code: str | None = None
    excluded: bool = False
    reason: str | None = None


def local_day(moment: datetime, timezone: str) -> date:
    """День в часовом поясе подопечного."""
    return moment.astimezone(ZoneInfo(timezone)).date()


def decide_session(
    *,
    kind: str,
    support_level: str,
    assisted: bool,
    feeling: str | None,
    acute_window_until: date | None,
    today: date,
) -> SessionDecision:
    """Можно ли начать сессию и исключать ли её из нормы.

    - «Под присмотром» — сессии и тесты недоступны (ТЗ 8.16.2);
    - «С поддержкой» — ежемесячная проверка только вместе с родственником (`assisted`, ТЗ 8.5);
    - самочувствие «Плохо» → исключить из нормы, причина `unwell` (ТЗ 8.22);
    - окно острого состояния → исключить, причина `acute` (ТЗ 8.24.4).
    """
    if support_level == "supervised":
        return SessionDecision(False, "SESSIONS_DISABLED")
    if kind == "screening" and support_level == "supported" and not assisted:
        return SessionDecision(False, "ASSISTANCE_REQUIRED")
    if acute_window_until is not None and today <= acute_window_until:
        return SessionDecision(True, excluded=True, reason="acute")
    if feeling == "bad":
        return SessionDecision(True, excluded=True, reason="unwell")
    return SessionDecision(True)
