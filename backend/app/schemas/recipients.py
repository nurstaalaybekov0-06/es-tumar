"""Подопечные (ТЗ 6.1 мастер и настройки, 9, 10.3)."""

from __future__ import annotations

import uuid
import zoneinfo
from datetime import datetime, time
from typing import Annotated, Literal, TypedDict, get_args

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StringConstraints,
    field_validator,
    model_validator,
    with_config,
)

Locale = Literal["ru", "ky"]
Gender = Literal["f", "m"]
SupportLevel = Literal["independent", "supported", "supervised"]
SignalLevel = Literal["watch", "discuss", "visit", "urgent"]
# Пункты чек-листов: безопасность дома (ТЗ 8.25) и системные функции телефона (ТЗ 8.26).
HomeChecklistKey = Literal[
    "gas",
    "stove_reminder",
    "night_light",
    "trip_hazards",
    "grab_bars",
    "pillbox",
    "phone_list",
    "id_card",
    "os_setup",
]
OsSetupKey = Literal["location", "sos", "medical", "font", "home_screen"]
HOME_CHECKLIST_KEYS: tuple[str, ...] = get_args(HomeChecklistKey)
OS_SETUP_KEYS: tuple[str, ...] = get_args(OsSetupKey)


def _without_nul(value: str) -> str:
    if "\x00" in value:
        raise ValueError("text cannot contain a null character")
    return value


def _valid_timezone(value: str) -> str:
    try:
        zoneinfo.ZoneInfo(value)
    except (zoneinfo.ZoneInfoNotFoundError, ValueError):
        raise ValueError("unknown timezone") from None
    return value


def _local_time(value: time) -> time:
    if value.tzinfo is not None:
        raise ValueError("checkin_deadline must be a local time without an offset")
    return value


DatabaseText = Annotated[str, AfterValidator(_without_nul)]
ShortText = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40), AfterValidator(_without_nul)
]
LongText = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120), AfterValidator(_without_nul)
]
Address = Annotated[
    str, StringConstraints(strip_whitespace=True, max_length=300), AfterValidator(_without_nul)
]
BirthYear = Annotated[int, Field(strict=True, ge=1900, le=2010)]
EducationYears = Annotated[int, Field(strict=True, ge=0, le=30)]
Lat = Annotated[float, Field(strict=True, ge=-90, le=90)]
Lng = Annotated[float, Field(strict=True, ge=-180, le=180)]
Radius = Annotated[int, Field(strict=True, ge=100, le=5000)]  # Диапазон БД (ТЗ 9).
Timezone = Annotated[DatabaseText, AfterValidator(_valid_timezone)]
LocalTime = Annotated[time, AfterValidator(_local_time)]
Relation = Annotated[
    str, StringConstraints(strip_whitespace=True, max_length=40), AfterValidator(_without_nul)
]


class RecipientCreate(BaseModel):
    """Мастер «Добавить близкого» (ТЗ 6.1, шаги 1–4)."""

    model_config = ConfigDict(extra="forbid")

    display_name: ShortText  # «Апа», «Ата», «Мама»
    full_name: LongText
    birth_year: BirthYear | None = None
    locale: Locale = "ky"
    grammatical_gender: Gender | None = None
    education_years: EducationYears | None = None
    reads_writes: StrictBool | None = None
    wears_glasses: StrictBool = False
    hearing_aid: StrictBool = False
    support_level: SupportLevel
    relation: Relation | None = None
    # Согласие близкого человека (или его законного представителя) обязательно (ТЗ 6.1, шаг 4; 12).
    consent: Literal[True]

    @field_validator("consent", mode="before")
    @classmethod
    def _explicit_consent(cls, value: object) -> object:
        if value is not True:
            raise ValueError("consent must be true")
        return value


@with_config(ConfigDict(extra="forbid"))
class RecipientPatch(TypedDict, total=False):
    """Изменение профиля и настроек (ТЗ 10.3).

    Профиль, режим, показ результатов, дом, геозона, детектор падений, утренняя отметка.
    """

    display_name: ShortText
    full_name: LongText
    birth_year: BirthYear | None
    locale: Locale
    timezone: Timezone
    grammatical_gender: Gender | None
    education_years: EducationYears | None
    reads_writes: StrictBool | None
    wears_glasses: StrictBool
    hearing_aid: StrictBool
    support_level: SupportLevel
    show_results_to_elder: StrictBool
    home_address: Address | None
    home_lat: Lat | None
    home_lng: Lng | None
    safe_zone_radius_m: Radius
    safe_zone_enabled: StrictBool
    fall_detection_enabled: StrictBool
    checkin_enabled: StrictBool
    checkin_deadline: LocalTime


def _home_point_complete(changes: RecipientPatch) -> RecipientPatch:
    if ("home_lat" in changes) != ("home_lng" in changes):
        raise ValueError("home_lat and home_lng must be set together")
    if (changes.get("home_lat") is None) != (changes.get("home_lng") is None):
        raise ValueError("home_lat and home_lng must be cleared together")
    return changes


RecipientChanges = Annotated[RecipientPatch, AfterValidator(_home_point_complete)]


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
    home_checklist: dict[HomeChecklistKey, bool] = Field(description="Пункты безопасности дома (ТЗ 8.25)")
    os_setup: dict[OsSetupKey, bool] = Field(description="Настроенные функции телефона (ТЗ 8.26)")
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


class ChecklistsPatch(BaseModel):
    """`PATCH /recipients/{rid}/checklists`: меняются только переданные пункты (ТЗ 10.3)."""

    model_config = ConfigDict(extra="forbid")

    home_checklist: dict[HomeChecklistKey, StrictBool] | None = None
    os_setup: dict[OsSetupKey, StrictBool] | None = None

    @model_validator(mode="after")
    def _something_to_change(self) -> ChecklistsPatch:
        if self.home_checklist is None and self.os_setup is None:
            raise ValueError("home_checklist or os_setup is required")
        return self


class ChecklistsOut(BaseModel):
    home_checklist: dict[HomeChecklistKey, bool]
    os_setup: dict[OsSetupKey, bool]


def known_marks(stored: object, keys: tuple[str, ...]) -> dict[str, bool]:
    """Отметки из jsonb: только известные пункты и только булевы значения."""
    if not isinstance(stored, dict):
        return {}
    return {key: value for key, value in stored.items() if key in keys and isinstance(value, bool)}
