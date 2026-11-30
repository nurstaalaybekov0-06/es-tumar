"""Сигналы и уровень рекомендации для кабинета семьи (ТЗ 8.24, 10.3)."""

from __future__ import annotations

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel

SignalLevel = Literal["watch", "discuss", "visit", "urgent"]
SourceKey = Literal["tests", "observations", "daily_life", "mood"]


class SignalReasonOut(BaseModel):
    code: str
    date: date  # местная дата последнего события
    strong: bool  # сильный сигнал: сам по себе даёт «Рекомендуем визит к врачу»
    text: str


class SignalSourceOut(BaseModel):
    key: SourceKey
    status: Literal["ok", "warn", "na"]  # na — источник не применяется («—», режим «Под присмотром»)
    title: str
    reasons: list[SignalReasonOut]


class SignalsOut(BaseModel):
    level: SignalLevel
    title: str
    text: str
    computed_at: datetime | None
    sources: list[SignalSourceOut]
    acute_since: datetime | None  # последняя тревога R4, если уровень «Срочно сегодня»
    acute_window_until: date | None  # будущие сессии до этой даты не идут в норму
