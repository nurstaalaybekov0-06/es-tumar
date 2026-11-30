"""Подопечные (ТЗ 6.1 мастер и настройки, 9, 10.3)."""

from __future__ import annotations

import uuid
import zoneinfo
from datetime import datetime, time
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

Locale = Literal["ru", "ky"]
Gender = Literal["f", "m"]
SupportLevel = Literal["independent", "supported", "supervised"]
SignalLevel = Literal["watch", "discuss", "visit", "urgent"]
ShortText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]
LongText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Address = Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)]
BirthYear = Annotated[int, Field(ge=1900, le=2010)]
EducationYears = Annotated[int, Field(ge=0, le=30)]
Lat = Annotated[float, Field(ge=-90, le=90)]
Lng = Annotated[float, Field(ge=-180, le=180)]
Radius = Annotated[int, Field(ge=100, le=5000)]


class RecipientCreate(BaseModel):
    """Мастер «Добавить близкого» (ТЗ 6.1, шаги 1–4)."""

    model_config = ConfigDict(extra="forbid")

    display_name: ShortText  # «Апа», «Ата», «Мама»
    full_name: LongText
    birth_year: BirthYear | None = None
    locale: Locale = "ky"
    grammatical_gender: Gender | None = None
    education_years: EducationYears | None = None
    reads_writes: bool | None = None
    wears_glasses: bool = False
    hearing_aid: bool = False
    support_level: SupportLevel = "independent"
    relation: Annotated[str, StringConstraints(strip_whitespace=True, max_length=40)] | None = None
    # Согласие близкого человека (или его законного представителя) обязательно (ТЗ 6.1, шаг 4; 12).
    consent: Literal[True]


class RecipientPatch(BaseModel):
    """Изменение профиля и настроек (ТЗ 10.3).

    Профиль, режим, показ результатов, дом, геозона, детектор падений, утренняя отметка.
    """

    model_config = ConfigDict(extra="forbid")

    display_name: ShortText | None = None
    full_name: LongText | None = None
    birth_year: BirthYear | None = None
    locale: Locale | None = None
    timezone: str | None = None
    grammatical_gender: Gender | None = None
    education_years: EducationYears | None = None
    reads_writes: bool | None = None
    wears_glasses: bool | None = None
    hearing_aid: bool | None = None
    support_level: SupportLevel | None = None
    show_results_to_elder: bool | None = None
    home_address: Address | None = None
    home_lat: Lat | None = None
    home_lng: Lng | None = None
    safe_zone_radius_m: Radius | None = None
    safe_zone_enabled: bool | None = None
    fall_detection_enabled: bool | None = None
    checkin_enabled: bool | None = None
    checkin_deadline: time | None = None

    @field_validator("timezone")
    @classmethod
    def _valid_timezone(cls, value: str | None) -> str | None:
        if value is None:
            return value
        try:
            zoneinfo.ZoneInfo(value)
        except (zoneinfo.ZoneInfoNotFoundError, ValueError):
            raise ValueError("unknown timezone") from None
        return value

    @model_validator(mode="after")
    def _home_point_complete(self) -> RecipientPatch:
        given = {"home_lat", "home_lng"} & self.model_fields_set
        if len(given) == 1:
            raise ValueError("home_lat and home_lng must be set together")
        return self


# Поля, которые нельзя обнулить (NOT NULL в БД): null для них — ошибка, а не «очистить».
NOT_NULL_FIELDS = frozenset(
    {
        "display_name",
        "full_name",
        "locale",
        "timezone",
        "wears_glasses",
        "hearing_aid",
        "support_level",
        "show_results_to_elder",
        "safe_zone_radius_m",
        "safe_zone_enabled",
        "fall_detection_enabled",
        "checkin_enabled",
        "checkin_deadline",
    }
)


class RecipientOut(BaseModel):
    id: uuid.UUID
    display_name: str
    full_name: str
    birth_year: int | None
    locale: Locale
    timezone: str
    grammatical_gender: Gender | None
    education_years: int | None
    reads_writes: bool | None
    wears_glasses: bool
    hearing_aid: bool
    support_level: SupportLevel
    support_level_changed_at: datetime | None
    show_results_to_elder: bool
    home_address: str | None
    home_lat: float | None
    home_lng: float | None
    safe_zone_radius_m: int
    safe_zone_enabled: bool
    fall_detection_enabled: bool
    checkin_enabled: bool
    checkin_deadline: time
    signal_level: SignalLevel
    last_seen_at: datetime | None
    created_at: datetime
    role: Literal["owner", "member"]


class RecipientListItem(BaseModel):
    """Карточка в списке `/family` (ТЗ 6.1): имя, был(а) в приложении, индекс, непрочитанные тревоги."""

    id: uuid.UUID
    display_name: str
    full_name: str
    support_level: SupportLevel
    signal_level: SignalLevel
    last_seen_at: datetime | None
    index_value: float | None
    unread_alerts: int
    role: Literal["owner", "member"]
