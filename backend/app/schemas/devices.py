"""Привязка телефона пожилого и устройства (ТЗ 4.3, 10.3, 10.6)."""

from __future__ import annotations

import uuid
from datetime import datetime, time
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints

from app.schemas.messages import DeviceMessageOut
from app.schemas.recipients import DatabaseText, Gender, Locale, SupportLevel
from app.schemas.relatives import DeviceRelativeOut

PairingCodeStr = Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^[0-9]{6}$")]


class PairingCodeOut(BaseModel):
    code: str
    expires_at: datetime
    pair_url: str


class PairIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: PairingCodeStr
    label: Annotated[DatabaseText, StringConstraints(strip_whitespace=True, max_length=60)] | None = None


class PairedRecipient(BaseModel):
    id: uuid.UUID
    display_name: str
    locale: Locale


class PairOut(BaseModel):
    device_token: str
    recipient: PairedRecipient


FallSensor = Literal["available", "unavailable", "no_permission"]


class DeviceOut(BaseModel):
    id: uuid.UUID
    label: str | None
    created_at: datetime
    last_seen_at: datetime | None
    fall_sensor: FallSensor | None = Field(
        description="Датчик падений на этом телефоне; `null` — телефон ещё не сообщал (ТЗ 8.9.3)"
    )


class DeviceMe(BaseModel):
    """`GET /device/me` (ТЗ 10.6); фото родных и альбом добавятся в своих задачах (8.1)."""

    id: uuid.UUID
    display_name: str
    locale: Locale
    grammatical_gender: Gender | None
    timezone: str
    home_address: str | None
    home_lat: float | None
    home_lng: float | None
    support_level: SupportLevel
    wears_glasses: bool
    hearing_aid: bool
    show_results_to_elder: bool
    checkin_enabled: bool
    checkin_deadline: time
    checked_in_today: bool
    fall_detection_enabled: bool
    consent_given: bool
    test_due: bool
    practiced_today: bool
    screenings_done: int
    messages: list[DeviceMessageOut] = Field(
        description="До 3 активных сообщений дня (свежие сверху) и непрослушанные открытки (ТЗ 8.18)"
    )
    relatives: list[DeviceRelativeOut] = Field(
        description="Родные: экстренные первыми, затем по порядку семьи (ТЗ 8.9.1, 8.10)"
    )


Lat = Annotated[float, Field(ge=-90, le=90)]
Lng = Annotated[float, Field(ge=-180, le=180)]


class HeartbeatIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lat: Lat | None = None
    lng: Lng | None = None
    accuracy: Annotated[float, Field(ge=0, le=100_000)] | None = None
    client_ts: datetime | None = None
    fall_sensor: FallSensor | None = Field(
        default=None, description="Датчик падений: телефон сообщает при запуске детектора (ТЗ 8.9.3)"
    )


class HeartbeatOut(BaseModel):
    geofence_state: Literal["unknown", "inside", "outside"]


class CheckinIn(BaseModel):
    """`POST /device/checkin` — «Я в порядке» (ТЗ 8.19)."""

    model_config = ConfigDict(extra="forbid")

    client_ts: AwareDatetime | None = Field(default=None, description="Время нажатия на телефоне (outbox)")
