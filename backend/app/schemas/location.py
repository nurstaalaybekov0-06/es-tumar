"""Геолокация, геозона и SOS (ТЗ 8.9.1–8.9.2, 10.4, 10.6, 10.1)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.schemas.devices import Lat, Lng

Accuracy = Annotated[float, Field(ge=0, le=100_000)]
GeofenceState = Literal["unknown", "inside", "outside"]


class SosIn(BaseModel):
    """`kind`: `sos` — «Мне плохо», `lost` — «Я потерялся». Без координат тоже отправляется."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["sos", "lost"]
    lat: Lat | None = None
    lng: Lng | None = None
    accuracy: Accuracy | None = None
    client_ts: datetime | None = Field(
        default=None,
        description="Время нажатия на телефоне; повтор из outbox с тем же временем не дублирует тревогу",
    )

    @model_validator(mode="after")
    def _pair(self) -> SosIn:
        if (self.lat is None) != (self.lng is None):
            raise ValueError("lat and lng must be set together")
        if self.client_ts is not None and self.client_ts.tzinfo is None:
            raise ValueError("client_ts must include a timezone")
        return self


class SosOut(BaseModel):
    alert_id: uuid.UUID


class FallIn(BaseModel):
    """Ответ на проверку после подозрения на падение (ТЗ 8.9.3)."""

    model_config = ConfigDict(extra="forbid")

    response: Literal["needs_help", "no_response", "confirmed_ok"]
    peak_g: Annotated[float, Field(ge=0, le=50, description="Пик ускорения при ударе, g")]
    lat: Lat | None = None
    lng: Lng | None = None
    accuracy: Accuracy | None = None
    client_ts: datetime | None = Field(
        default=None,
        description="Время ответа на телефоне; повтор из outbox с тем же временем не дублирует тревогу",
    )

    @model_validator(mode="after")
    def _pair(self) -> FallIn:
        if (self.lat is None) != (self.lng is None):
            raise ValueError("lat and lng must be set together")
        if self.client_ts is not None and self.client_ts.tzinfo is None:
            raise ValueError("client_ts must include a timezone")
        return self


class FakeLocationIn(BaseModel):
    """Демо (ТЗ 10.1): `recipient_id` — только для входа семьи; с токеном устройства берётся из токена."""

    model_config = ConfigDict(extra="forbid")

    recipient_id: uuid.UUID | None = None
    lat: Lat
    lng: Lng
    accuracy: Accuracy = 20


class LocationPointOut(BaseModel):
    lat: float
    lng: float
    accuracy_m: float | None
    at: datetime


class LocationOut(BaseModel):
    """`GET /recipients/{rid}/location`: последняя точка, трек за период и настройки зоны."""

    last: LocationPointOut | None
    points: list[LocationPointOut] = Field(description="Трек по времени, старые первыми")
    geofence_state: GeofenceState
    geofence_state_changed_at: datetime | None
    safe_zone_enabled: bool
    safe_zone_radius_m: int
    home_lat: float | None
    home_lng: float | None
