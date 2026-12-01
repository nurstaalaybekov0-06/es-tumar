"""Сигналы по четырём источникам и уровень рекомендации семье (ТЗ 8.24.1–8.24.2).

`evaluate` — чистая функция над фактами (тревоги, опросники, дневник, лекарства);
`app/services/signal_store.py` достаёт факты из БД и сохраняет результат.
Пороги ниже калибруются после пилота.
"""

from __future__ import annotations

import math
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

from app.services.observations import config as obs_config
from app.services.observations.journal import JOURNAL_GROUPS

# --- пороги (ТЗ 8.24.1) -------------------------------------------------------------------------------
WINDOW = timedelta(days=60)  # «за последние 60 дней»
JOURNAL_MEMORY_WINDOW = timedelta(days=30)
JOURNAL_MEMORY_MIN = 3  # ≥ 3 записей группы «память» за 30 дней
JOURNAL_ANY_KINDS = ("got_lost", "not_recognized", "unusual_behavior")  # любая такая запись
MEDICATION_WINDOW = timedelta(days=30)
MEDICATION_MIN_ADHERENCE = 0.8  # соблюдение режима < 80 %
NIGHT_START, NIGHT_END = time(22, 0), time(6, 0)  # `geofence_exit` ночью
CHECKIN_WINDOW = timedelta(days=14)
CHECKIN_MIN = 3  # ≥ 3 `checkin_missed` за 14 дней
FALL_MIN = 2  # ≥ 2 падения за 60 дней
MOOD_WINDOW = timedelta(days=30)
MOOD_MIN = 3  # `mood_change` ≥ 3 раз за 30 дней
URGENT_WINDOW = timedelta(hours=72)  # R4 за последние 72 часа → «Срочно сегодня»
ACUTE_DAYS_BEFORE = 2
ACUTE_DAYS_AFTER = 14
CLOCK_DROP_STRONG_MIN_EDUCATION = 5  # `clock_drop` — сильный сигнал при образовании ≥ 5 лет

SOURCES = ("tests", "observations", "daily_life", "mood")
LEVELS = ("watch", "discuss", "visit", "urgent")


def level_rank(level: str) -> int:
    return LEVELS.index(level) if level in LEVELS else 0


# --- факты -----------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class AlertFact:
    kind: str
    severity: str
    created_at: datetime
    resolved: bool = False  # для `acute_change`: семья закрыла окно «Состояние вернулось к обычному»
    occurred_at: datetime | None = None  # момент события R4, если известен


@dataclass(frozen=True)
class QuestionnaireFact:
    kind: str
    created_at: datetime
    valid: bool
    score: float | None
    flags: tuple[str, ...]


@dataclass(frozen=True)
class JournalFact:
    kind: str
    occurred_at: datetime


@dataclass(frozen=True)
class Facts:
    alerts: tuple[AlertFact, ...] = ()
    questionnaires: tuple[QuestionnaireFact, ...] = ()
    journal: tuple[JournalFact, ...] = ()
    medication: tuple[int, int] = (0, 0)  # (подтверждено, всего с исходом) за 30 дней


@dataclass
class Reason:
    code: str
    day: str  # местная дата последнего события, YYYY-MM-DD
    strong: bool = False
    params: dict = field(default_factory=dict)

    def to_json(self) -> dict:
        return {"code": self.code, "date": self.day, "strong": self.strong, "params": self.params}


@dataclass
class SourceResult:
    status: str  # ok / warn / na
    reasons: list[Reason]


@dataclass
class SignalResult:
    level: str
    sources: dict[str, SourceResult]
    acute_since: datetime | None  # время последнего острого события (если уровень urgent)

    @property
    def strong(self) -> bool:
        return any(r.strong for s in self.sources.values() for r in s.reasons)

    def to_json(self, computed_at: datetime) -> dict:
        return {
            "level": self.level,
            "computed_at": computed_at.isoformat(),
            "sources": {
                key: {"status": s.status, "reasons": [r.to_json() for r in s.reasons]}
                for key, s in self.sources.items()
            },
            "acute_since": self.acute_since.isoformat() if self.acute_since else None,
        }


def routine_level(warning_count: int, strong: bool) -> str:
    if warning_count >= 2 or strong:
        return "visit"
    return "discuss" if warning_count == 1 else "watch"


def is_urgent(occurred_at: datetime, now: datetime) -> bool:
    return occurred_at >= now.astimezone(UTC) - URGENT_WINDOW


def stored_level_at(stored: dict, now: datetime, default: str = "watch") -> str:
    """Учитывает срок срочности между ежедневными пересчётами."""
    level = stored.get("level", default)
    acute_since = stored.get("acute_since")
    if level != "urgent" or (acute_since and is_urgent(datetime.fromisoformat(acute_since), now)):
        return level
    sources = stored.get("sources") or {}
    warnings = [source for source in sources.values() if source["status"] == "warn"]
    return routine_level(len(warnings), any(r.get("strong") for s in warnings for r in s["reasons"]))


# --- расчёт ----------------------------------------------------------------------------------------------


def _day(moment: datetime, tz: ZoneInfo) -> str:
    return moment.astimezone(tz).date().isoformat()


def _latest(moments: Iterable[datetime]) -> datetime:
    return max(moments)


def _is_night(moment: datetime, tz: ZoneInfo) -> bool:
    local = moment.astimezone(tz).time()
    return local >= NIGHT_START or local < NIGHT_END


def _tests(facts: Facts, now: datetime, tz: ZoneInfo, education_years: int | None) -> list[Reason]:
    reasons = []
    for kind in ("decline", "clock_drop"):
        hits = [a.created_at for a in facts.alerts if a.kind == kind and a.created_at >= now - WINDOW]
        if hits:
            strong = (
                kind == "clock_drop"
                and education_years is not None
                and education_years >= CLOCK_DROP_STRONG_MIN_EDUCATION
            )
            reasons.append(Reason(kind, _day(_latest(hits), tz), strong, {"count": len(hits)}))
    return reasons


def _observations(facts: Facts, now: datetime, tz: ZoneInfo) -> list[Reason]:
    reasons = []
    recent = [
        q for q in facts.questionnaires if q.created_at >= now - WINDOW and q.kind in ("iqcode16", "iadl8")
    ]
    iqcodes = [q for q in recent if q.kind == "iqcode16" and q.valid]
    iqcode_signals = (
        (
            "iqcode_threshold",
            True,
            [q for q in iqcodes if q.score is not None and q.score >= obs_config.IQCODE_THRESHOLD],
        ),
        ("iqcode_rise", False, [q for q in iqcodes if "iqcode_rise" in q.flags]),
    )
    for code, strong, hits in iqcode_signals:
        if hits:
            last = max(hits, key=lambda q: q.created_at)
            params = {"score": round(last.score or 0, 2)}
            reasons.append(Reason(code, _day(last.created_at, tz), strong, params))
    lost: dict[str, datetime] = {}
    for q in recent:
        for flag in q.flags if q.kind == "iadl8" else ():
            if flag.startswith("iadl_loss:"):
                area = flag.split(":", 1)[1]
                lost[area] = max(lost.get(area, q.created_at), q.created_at)
    if lost:
        areas = [a for a in obs_config.IADL_AREAS if a in lost]
        strong = any(a in obs_config.IADL_STRONG_LOSS_AREAS for a in areas)
        reasons.append(Reason("iadl_loss", _day(max(lost.values()), tz), strong, {"areas": areas}))
    memory = [
        j.occurred_at
        for j in facts.journal
        if JOURNAL_GROUPS.get(j.kind) == "memory" and j.occurred_at >= now - JOURNAL_MEMORY_WINDOW
    ]
    if len(memory) >= JOURNAL_MEMORY_MIN:
        reasons.append(Reason("journal_memory", _day(_latest(memory), tz), False, {"count": len(memory)}))
    for kind in JOURNAL_ANY_KINDS:
        hits = [j.occurred_at for j in facts.journal if j.kind == kind and j.occurred_at >= now - WINDOW]
        if hits:
            strong = kind == "unusual_behavior"
            reasons.append(Reason(f"journal_{kind}", _day(_latest(hits), tz), strong, {"count": len(hits)}))
    return reasons


def _daily_life(facts: Facts, now: datetime, tz: ZoneInfo) -> list[Reason]:
    reasons = []
    confirmed, total = facts.medication
    if total > 0 and confirmed / total < MEDICATION_MIN_ADHERENCE:
        # Целые проценты вниз: 79,8 % показываем как 79 %, а не 80 % (ниже порога, как и данные).
        percent = math.floor(100 * confirmed / total)
        reasons.append(Reason("medication_adherence", _day(now, tz), False, {"percent": percent}))
    recent = [a for a in facts.alerts if a.created_at >= now - WINDOW]
    night = [a.created_at for a in recent if a.kind == "geofence_exit" and _is_night(a.created_at, tz)]
    if night:
        reasons.append(Reason("geofence_night", _day(_latest(night), tz), False, {"count": len(night)}))
    for kind in ("lost", "lost_found"):
        hits = [a.created_at for a in recent if a.kind == kind]
        if hits:
            reasons.append(Reason(kind, _day(_latest(hits), tz), True, {"count": len(hits)}))
    checkins = [
        a.created_at for a in recent if a.kind == "checkin_missed" and a.created_at >= now - CHECKIN_WINDOW
    ]
    if len(checkins) >= CHECKIN_MIN:
        reasons.append(Reason("checkin_missed", _day(_latest(checkins), tz), False, {"count": len(checkins)}))
    # Падения: отмеченные телефоном (кроме ответа «я в порядке» — severity info) и записанные семьёй.
    falls = [a.created_at for a in recent if a.kind == "fall" and a.severity != "info"]
    falls += [j.occurred_at for j in facts.journal if j.kind == "fall" and j.occurred_at >= now - WINDOW]
    if len(falls) >= FALL_MIN:
        reasons.append(Reason("falls", _day(_latest(falls), tz), False, {"count": len(falls)}))
    return reasons


def _mood(facts: Facts, now: datetime, tz: ZoneInfo) -> list[Reason]:
    reasons = []
    gds = [
        q
        for q in facts.questionnaires
        if q.kind == "gds15"
        and q.valid
        and q.score is not None
        and q.score > obs_config.GDS_THRESHOLD
        and q.created_at >= now - WINDOW
    ]
    if gds:
        last = max(gds, key=lambda q: q.created_at)
        reasons.append(Reason("gds", _day(last.created_at, tz), False, {"score": last.score}))
    moods = [
        j.occurred_at for j in facts.journal if j.kind == "mood_change" and j.occurred_at >= now - MOOD_WINDOW
    ]
    if len(moods) >= MOOD_MIN:
        reasons.append(Reason("journal_mood_change", _day(_latest(moods), tz), False, {"count": len(moods)}))
    return reasons


def evaluate(
    facts: Facts, *, support_level: str, education_years: int | None, timezone: str, now: datetime
) -> SignalResult:
    tz = ZoneInfo(timezone)
    sources: dict[str, SourceResult] = {}
    if support_level == "supervised":  # «Тесты» не применяются — показывается «—»
        sources["tests"] = SourceResult("na", [])
    else:
        tests = _tests(facts, now, tz, education_years)
        sources["tests"] = SourceResult("warn" if tests else "ok", tests)
    for key, collect in (("observations", _observations), ("daily_life", _daily_life), ("mood", _mood)):
        reasons = collect(facts, now, tz)
        sources[key] = SourceResult("warn" if reasons else "ok", reasons)

    acute = [
        a.occurred_at or a.created_at
        for a in facts.alerts
        if a.kind == "acute_change" and not a.resolved and is_urgent(a.occurred_at or a.created_at, now)
    ]
    warning_count = sum(s.status == "warn" for s in sources.values())
    strong = any(r.strong for s in sources.values() for r in s.reasons)
    level = "urgent" if acute else routine_level(warning_count, strong)
    return SignalResult(level=level, sources=sources, acute_since=max(acute) if acute else None)
