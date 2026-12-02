"""Кабинет семьи: обзор и данные экранов (ТЗ 6.1, 10.3)."""

from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Any, Literal

from pydantic import BaseModel

from app.schemas.clock import ClockScoreResponse
from app.schemas.signals import SignalsOut


class SessionContextOut(BaseModel):
    """Пометки контекста: с помощью, плохое самочувствие или острое состояние — не учтено в норме."""

    assisted: bool
    excluded_from_index: bool
    excluded_reason: Literal["unwell", "acute", "manual"] | None


class AlertOut(BaseModel):
    id: uuid.UUID
    kind: str
    severity: Literal["info", "warning", "critical"]
    created_at: datetime
    acknowledged_at: datetime | None
    acknowledged_by: uuid.UUID | None
    payload: dict[str, Any]
    text: str | None  # готовый текст для decline / clock_drop; для остальных — подпись по kind на фронте


class AlertPage(BaseModel):
    items: list[AlertOut]
    next_before: str | None


class DomainOut(BaseModel):
    key: Literal["memory", "speed", "visuospatial", "language"]
    z: float
    label: Literal["normal", "slightly_below", "notably_below"]


class IndexPointOut(BaseModel):
    day: date
    value: float | None
    label: Literal["green", "yellow", "orange"] | None
    baseline_ready: bool
    domains: list[DomainOut]


class CheckMarkerOut(BaseModel):
    day: date
    clock_test_id: uuid.UUID
    total: int


class IndexOut(BaseModel):
    calculated: bool  # false в режиме «Под присмотром» — «Индекс не рассчитывается»
    baseline_ready: bool
    sessions_to_baseline: int | None  # None, если расчёт отключён или в окне уже не собрать норму
    value: float | None  # последний снимок
    label: Literal["green", "yellow", "orange"] | None
    trend: float | None  # разница с значением 4 недели назад
    domains: list[DomainOut]
    points: list[IndexPointOut]
    checks: list[CheckMarkerOut]
    support_level_changed_at: datetime | None


class ClockTestListItem(BaseModel):
    id: uuid.UUID
    created_at: datetime
    total: int
    contour: int
    numbers: int
    hands: int
    level: Literal["ok", "attention", "concern"] | None
    thumbnail: str | None
    context: SessionContextOut | None


class ClockTestDetail(ClockScoreResponse):
    id: uuid.UUID
    created_at: datetime
    raw: dict[str, Any]  # формат 8.1.3 — для повтора рисования
    context: SessionContextOut | None


class GameOut(BaseModel):
    id: uuid.UUID
    game: str
    local_day: date
    started_at: datetime
    finished_at: datetime
    counts_for_index: bool
    metrics: dict[str, Any]
    context: SessionContextOut | None


class MedicationEventOut(BaseModel):
    id: uuid.UUID
    title: str
    scheduled_for: datetime
    status: Literal["pending", "notified", "confirmed", "missed", "skipped"]


class MedicationOut(BaseModel):
    today: list[MedicationEventOut]
    adherence_7d: int | None  # % подтверждённых из событий с исходом; None — нет данных
    adherence_30d: int | None


class LastClockOut(BaseModel):
    id: uuid.UUID
    created_at: datetime
    total: int
    level: Literal["ok", "attention", "concern"] | None
    thumbnail: str | None


class LastQuestionnaireOut(BaseModel):
    id: uuid.UUID
    created_at: datetime
    score: float | None
    valid: bool
    flags: list[str]


class ObservationsSummaryOut(BaseModel):
    last_iqcode: LastQuestionnaireOut | None
    next_questionnaire_in_days: int  # 0 — пора заполнить
    journal_counts_30d: dict[str, int]


class RecipientHeaderOut(BaseModel):
    id: uuid.UUID
    display_name: str
    full_name: str
    timezone: str
    support_level: Literal["independent", "supported", "supervised"]
    role: Literal["owner", "member"]
    last_seen_at: datetime | None
    active_devices: int
    last_location_at: datetime | None
    checkin_enabled: bool
    last_checkin_at: datetime | None
    checked_in_today: bool


class OverviewOut(BaseModel):
    recipient: RecipientHeaderOut
    signals: SignalsOut
    unread_alerts: list[AlertOut]  # warning и critical без «Понятно» — баннер
    index: IndexOut
    medication: MedicationOut
    last_clock_test: LastClockOut | None
    next_check_in_days: int | None  # 0 — пора, None — в режиме «Под присмотром»
    test_requested_at: datetime | None
    observations: ObservationsSummaryOut
    recent_alerts: list[AlertOut]  # последние 5


class TestRequestedOut(BaseModel):
    test_requested_at: datetime
