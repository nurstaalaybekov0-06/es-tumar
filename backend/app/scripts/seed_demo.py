"""Демо-данные (ТЗ 8.13).

    python -m app.scripts.seed_demo --email demo@es.kg --password "$DEMO_PASSWORD" --days 120 [--reset]

Создаёт пользователя семьи (Supabase Admin API; без ключей — локальный режим, QUESTION-12),
подопечного «Апа» и историю за `--days` дней с фиксированным seed: стабильные игры, затем снижение
за последние 35 дней, 5 ежемесячных проверок (часы 10/10/9/8/6), наблюдения семьи, напоминания,
тревоги, геоточки. Затем пересчитывает индекс за все дни, прогоняет правила (как ежедневный тик
в 20:00) и сигналы. Telegram не отправляется.
"""

from __future__ import annotations

import argparse
import asyncio
import logging
import math
import random
import sys
import time as clock
import uuid
from collections.abc import Iterable
from contextlib import nullcontext
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from typing import Protocol
from zoneinfo import ZoneInfo

import httpx
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.config import Settings, get_settings
from app.db import create_engine, create_sessionmaker
from app.ml.digits import load_recognizer
from app.models import (
    Alert,
    CareCircleMember,
    CareRecipient,
    ClockTest,
    ElderSession,
    FamilyMessage,
    GameResult,
    IdCard,
    IdCardScan,
    IndexSnapshot,
    JournalEntry,
    LocationPing,
    Profile,
    Questionnaire,
    Relative,
    Reminder,
    ReminderEvent,
    SpeechTest,
)
from app.schemas.clock import ClockScoreResponse
from app.schemas.sessions import (
    OrientationMetrics,
    PairsMetrics,
    RecallMetrics,
    SequenceMetrics,
    SessionFinish,
    TrailMetrics,
)
from app.security import new_token
from app.services.clock.recognizer import LabelHintRecognizer
from app.services.clock.scorer import score_clock
from app.services.clock.synthetic import ClockSpec, HandSpec, make_clock
from app.services.clock.thumbnail import clock_thumbnail
from app.services.clock.types import ClockInput
from app.services.index import rules
from app.services.index.compute import compute_snapshot
from app.services.index.store import load_observations, save_baselines
from app.services.observations import config as obs_config
from app.services.observations.iadl import iadl_flags, score_iadl
from app.services.observations.iqcode import iqcode_flags, score_iqcode
from app.services.signal_store import refresh_signals
from app.services.storage import Storage, create_storage, recipient_prefix

logger = logging.getLogger("seed_demo")

SEED = 20261130
TZ_NAME = "Asia/Bishkek"
TZ = ZoneInfo(TZ_NAME)
DEMO_FULL_NAME = "Бурул Демо"
FAMILY_NAME = "Нурлан (демо)"
HOME_LAT, HOME_LNG = 42.8746, 74.5698  # Бишкек
GAMES_SHARE = 0.85  # игры в ~85 % дней
PLAY_BLOCK_DAYS = 21
DECLINE_DAYS = 35  # дни −35…0 — линейное ухудшение
DECLINE_SD = 1.8  # до −1.8 SD к сегодняшнему дню
CHECK_DAYS = (-118, -89, -60, -31, -2)
RECALL_HITS = (3, 3, 3, 2, 1)
ORIENTATION = (5, 5, 5, 4, 3)
ORIENTATION_WRONG: tuple[list[str], ...] = ([], [], [], ["season"], ["season", "part_of_day"])
GDS_SCORES = {-89: 2, -2: 4}
IQCODE = {-118: 1, -28: 4, -1: 7}  # число пунктов «немного хуже» (4) при остальных 3: 3.06 → 3.25 → 3.44
IQCODE_WORSE_ORDER = ("2", "3", "6", "7", "14", "13", "5")
ADHERENCE_EARLY, ADHERENCE_LATE, LATE_DAYS = 0.95, 0.72, 28
EARLY_ADHERENCE_PERIOD = 20
CLOCK_FIXTURES = Path(__file__).with_name("fixtures") / "clocks"
GDS_NO_SCORES = frozenset({1, 5, 7, 11, 13})  # ТЗ 8.23: балл за «нет»

_H, _M = HandSpec(335.0, 0.5), HandSpec(60.0, 0.75)
CLOCKS: tuple[ClockSpec, ...] = (
    ClockSpec(seed=11),  # 10
    ClockSpec(seed=12, pause_range_s=(0.6, 3.2)),  # 10
    ClockSpec(
        seed=13, hands=(HandSpec(352.0, 0.5), _M), pause_range_s=(0.8, 3.8)
    ),  # 9: часовая с лёгкой ошибкой
    ClockSpec(  # 8: два числа за кругом и одинаковые стрелки
        seed=14,
        radius_overrides={2: 1.35, 7: 1.35},
        hands=(HandSpec(335, 0.65), HandSpec(60, 0.65)),
        pause_range_s=(1.0, 4.5),
        latency_hands_ms=6000.0,
    ),
    ClockSpec(  # 6: нет 4 и 9, минутная на «10»
        seed=15,
        missing=frozenset({4, 9}),
        hands=(_H, HandSpec(300.0, 0.75)),
        pause_range_s=(1.5, 6.0),
        latency_hands_ms=9000.0,
    ),
)
CLOCK_TOTALS = (10, 10, 9, 8, 6)


# --- пользователь семьи ------------------------------------------------------------------------------


class AuthAdmin(Protocol):
    async def ensure_user(self, email: str, password: str, full_name: str) -> uuid.UUID: ...


class LocalAuthAdmin:
    """Без ключей Supabase: детерминированный id по почте. Войти через Supabase им нельзя (QUESTION-12)."""

    async def ensure_user(self, email: str, password: str, full_name: str) -> uuid.UUID:
        return uuid.uuid5(uuid.NAMESPACE_URL, f"es-demo:{email.strip().lower()}")


class DemoSeedError(RuntimeError):
    """Ошибка с сообщением, безопасным для вывода в CLI."""


class SupabaseAuthAdmin:
    """Supabase Admin API: создать подтверждённого пользователя или найти существующего по почте."""

    def __init__(self, supabase_url: str, secret_key: str, client: httpx.AsyncClient | None = None) -> None:
        self._base = f"{supabase_url.rstrip('/')}/auth/v1/admin/users"
        self._headers = {"apikey": secret_key}
        if not secret_key.startswith("sb_secret_"):
            self._headers["Authorization"] = f"Bearer {secret_key}"
        self._client = client

    async def ensure_user(self, email: str, password: str, full_name: str) -> uuid.UUID:
        email = email.strip().lower()
        try:
            async with asyncio.timeout(20):
                client_ctx = (
                    nullcontext(self._client) if self._client is not None else httpx.AsyncClient(timeout=10)
                )
                async with client_ctx as client:
                    created = await client.post(
                        self._base,
                        headers=self._headers,
                        follow_redirects=False,
                        json={
                            "email": email,
                            "password": password,
                            "email_confirm": True,
                            "user_metadata": {"full_name": full_name},
                        },
                    )
                    if created.is_success:
                        return uuid.UUID(created.json()["id"])
                    if not self._email_exists(created):
                        raise DemoSeedError(
                            f"Supabase Admin API: создание пользователя, HTTP {created.status_code}"
                        )
                    return await self._find_user(client, email)
        except (httpx.RequestError, httpx.InvalidURL, TimeoutError):
            raise DemoSeedError("Supabase Admin API: не удалось выполнить сетевой запрос") from None
        except (AttributeError, KeyError, TypeError, ValueError):
            raise DemoSeedError("Supabase Admin API: некорректный ответ или настройки") from None

    @staticmethod
    def _email_exists(response: httpx.Response) -> bool:
        if response.status_code == 409:
            return True
        if response.status_code != 422:
            return False
        error = response.json()
        return error.get("error_code") in {"email_exists", "user_already_exists"} or (
            error.get("msg") == "A user with this email address has already been registered"
        )

    async def _find_user(self, client: httpx.AsyncClient, email: str) -> uuid.UUID:
        page = 1
        while True:
            listed = await client.get(
                self._base,
                params={"page": page, "per_page": 50},
                headers=self._headers,
                follow_redirects=False,
            )
            if not listed.is_success:
                raise DemoSeedError(f"Supabase Admin API: поиск пользователя, HTTP {listed.status_code}")
            for user in listed.json()["users"]:
                if str(user.get("email", "")).lower() == email:
                    return uuid.UUID(user["id"])
            if "next" not in listed.links:
                raise DemoSeedError("Supabase Admin API: пользователь с этой почтой не найден")
            # Ссылки используются только как признак следующей страницы. Ключ остаётся на заданном хосте.
            page += 1


def admin_for(settings: Settings) -> AuthAdmin:
    url, key = settings.SUPABASE_URL.strip(), settings.SUPABASE_SECRET_KEY.strip()
    if url and key:
        return SupabaseAuthAdmin(url, key)
    if key:
        raise DemoSeedError("Для SUPABASE_SECRET_KEY требуется SUPABASE_URL")
    # TODO(QUESTION-12): локальный режим — без Supabase войти демо-пользователем нельзя.
    logger.warning("SUPABASE_URL/SUPABASE_SECRET_KEY not set: local demo user id, Supabase login unavailable")
    return LocalAuthAdmin()


# --- генерация ----------------------------------------------------------------------------------------


@dataclass
class DemoResult:
    user_id: uuid.UUID
    recipient_id: uuid.UUID
    created: bool
    seconds: float = 0.0


def at(day: date, hour: int, minute: int = 0) -> datetime:
    return datetime.combine(day, time(hour, minute), tzinfo=TZ)


def decline_z(offset: int) -> float:
    """z-сдвиг метрики: 0 до дня −35, затем линейно до −1.8 к сегодняшнему дню."""
    if offset < -DECLINE_DAYS:
        return 0.0
    return -DECLINE_SD * (offset + DECLINE_DAYS) / DECLINE_DAYS


def game_metrics(rng: random.Random, z: float) -> dict[str, dict[str, int | float]]:
    """Метрики трёх ежедневных игр: норма с шумом, ухудшение `z` в SD (знак по направлению метрики)."""

    def noisy(sd: float) -> float:
        return rng.gauss(0, sd * 0.8)

    span = max(2, min(9, round(5.5 + 0.5 * z + noisy(0.5))))
    rt = math.exp(math.log(820) - 0.05 * z + noisy(0.05))
    moves = max(6, round(6 / min(0.98, max(0.3, 0.72 + 0.05 * z + noisy(0.05)))))
    pairs_ms = math.exp(math.log(68_000) - 0.05 * z + noisy(0.05))
    trail_ms = math.exp(math.log(41_000) - 0.05 * z + noisy(0.05))
    return {
        "sequence": SequenceMetrics(
            span=span, errors=2, mean_inter_tap_ms=round(rt, 1), duration_ms=int(span * 9000 + rt * 4)
        ).model_dump(),
        "pairs": PairsMetrics(
            moves=moves,
            efficiency=6 / moves,
            perseverative_errors=min(moves - 6, max(0, round(-z))),
            duration_ms=int(pairs_ms),
        ).model_dump(),
        "trail": TrailMetrics(
            duration_ms=int(trail_ms),
            errors=max(0, round(-z + noisy(0.4))),
            mean_inter_tap_ms=round(trail_ms / 11, 1),
            layout_id=rng.randrange(10),
        ).model_dump(),
    }


def local_today(now: datetime) -> date:
    return now.astimezone(TZ).date()


async def seed_demo(
    sessionmaker: async_sessionmaker[AsyncSession],
    *,
    email: str,
    password: str,
    days: int = 120,
    reset: bool = False,
    admin: AuthAdmin,
    now: datetime | None = None,
    seed: int = SEED,
    storage: Storage | None = None,
) -> DemoResult:
    started = clock.monotonic()
    if days < 120:
        raise ValueError("--days must be at least 120: the scenario uses checks on day −118")
    now = now or datetime.now(UTC)
    if now.utcoffset() is None:
        raise ValueError("now must include a timezone")
    user_id = await admin.ensure_user(email, password, FAMILY_NAME)
    async with sessionmaker() as session:
        await session.execute(
            insert(Profile)
            .values(id=user_id, full_name=FAMILY_NAME, locale="ru")
            .on_conflict_do_nothing(index_elements=[Profile.id])
        )
        # Два параллельных запуска для одной семьи не могут пересоздавать один набор одновременно.
        await session.execute(select(Profile.id).where(Profile.id == user_id).with_for_update())
        existing = await session.scalar(
            select(CareRecipient.id).where(CareRecipient.created_by == user_id, CareRecipient.is_demo)
        )
        if existing and not reset:
            return DemoResult(user_id, existing, created=False, seconds=clock.monotonic() - started)
        if existing:
            await session.execute(delete(CareRecipient).where(CareRecipient.id == existing))
        rid = await _build(session, seed, user_id, days, now)
        if existing and storage is not None:
            try:
                await storage.delete_prefix(recipient_prefix(existing))
            except Exception:
                raise DemoSeedError("Не удалось удалить файлы демо-подопечного из Storage") from None
        await session.commit()
    return DemoResult(user_id, rid, created=True, seconds=clock.monotonic() - started)


async def _build(session: AsyncSession, seed: int, user_id: uuid.UUID, days: int, now: datetime) -> uuid.UUID:
    today = local_today(now)
    start_day = today - timedelta(days=days)
    last_ping = now - timedelta(minutes=10)
    zone_return = at(today - timedelta(days=3), 16, 45)
    recipient = CareRecipient(
        is_demo=True,
        display_name="Апа",
        full_name=DEMO_FULL_NAME,
        birth_year=1952,
        locale="ky",
        timezone=TZ_NAME,
        grammatical_gender="f",
        education_years=10,
        reads_writes=True,
        wears_glasses=True,
        hearing_aid=False,
        support_level="independent",
        home_address="Бишкек, ул. Токтогула, 100",
        home_lat=HOME_LAT,
        home_lng=HOME_LNG,
        safe_zone_radius_m=500,
        safe_zone_enabled=True,
        geofence_state="inside",
        geofence_state_changed_at=zone_return,
        fall_detection_enabled=True,
        checkin_enabled=True,
        checkin_deadline=time(11, 0),
        consent_at=at(start_day, 0),
        consent_by=user_id,
        created_by=user_id,
        created_at=at(start_day, 0),
        last_seen_at=last_ping,
        last_lat=HOME_LAT + 0.0003,
        last_lng=HOME_LNG - 0.0002,
        last_accuracy_m=20,
        last_location_at=last_ping,
    )
    session.add(recipient)
    await session.flush()
    rid = recipient.id
    session.add(
        CareCircleMember(
            recipient_id=rid, user_id=user_id, role="owner", relation="сын", created_at=recipient.created_at
        )
    )

    nurlan = Relative(
        recipient_id=rid,
        name="Нурлан",
        relation="уулу / сын",
        phone="+996 555 000 001",
        is_emergency=True,
        consent_confirmed=True,
        sort_order=0,
        created_by=user_id,
        created_at=recipient.created_at,
        updated_at=recipient.created_at,
    )
    aiperi = Relative(
        recipient_id=rid,
        name="Айпери",
        relation="небереси / внучка",
        phone="+996 555 000 002",
        is_emergency=False,
        consent_confirmed=True,
        sort_order=1,
        created_by=user_id,
        created_at=recipient.created_at,
        updated_at=recipient.created_at,
    )
    session.add_all([nurlan, aiperi])
    await session.flush()

    await _reminders(session, seed, rid, user_id, start_day, today, now)
    await _history(session, seed, rid, start_day, today, now)
    _observations(session, rid, user_id, today)
    _journal(session, rid, user_id, today)
    _alerts_and_places(session, rid, today, now)

    session.add(
        FamilyMessage(
            recipient_id=rid,
            author=user_id,
            kind="day_note",
            text="Бүгүн саат 15:00дө Айпери келет",
            show_from=min(now, at(today, 8)),
            show_until=at(today + timedelta(days=1), 0),
            created_at=min(now, at(today, 8)),
        )
    )
    card = IdCard(
        recipient_id=rid,
        token=new_token(16),
        shown_name="Апа",
        phone_relative_ids=[nurlan.id],
        show_memory_line=False,
        created_by=user_id,
        created_at=at(start_day, 10),
        last_scanned_at=at(today - timedelta(days=20), 17, 40),
    )
    session.add(card)
    await session.flush()
    session.add(
        IdCardScan(
            card_id=card.id,
            kind="view",
            created_at=at(today - timedelta(days=20), 17, 40),
        )
    )
    await session.flush()

    await _index_history(session, recipient, start_day, today, now)
    await refresh_signals(session, rid, now)  # сообщения в Telegram не отправляем
    return rid


async def _index_history(
    session: AsyncSession, recipient: CareRecipient, start: date, today: date, now: datetime
) -> None:
    # Новая история: один раз загружаем наблюдения, сохраняем все снимки и актуальную норму.
    observations = await load_observations(session, recipient)
    snapshots: dict[date, float | None] = {}
    recent_alerts: list[tuple[str, date]] = []
    alerted_results: set[tuple[str, str]] = set()
    for offset in range((today - start).days + 1):
        day = start + timedelta(days=offset)
        snap = compute_snapshot(day, observations)
        session.add(
            IndexSnapshot(
                recipient_id=recipient.id,
                day=day,
                value=snap.value,
                domains=snap.domains,
                metrics_used=snap.metrics_used,
                baseline_ready=snap.baseline_ready,
                created_at=min(at(day, 20), now),
            )
        )
        snapshots[day] = snap.value
        snapshots.pop(day - timedelta(days=rules.R2_WINDOW_DAYS), None)
        for hit in rules.evaluate_rules(
            day,
            snapshots,
            clock=[o for o in observations.get("clock_total", ()) if o.day <= day],
            clock_baseline=snap.baselines.get("clock_total"),
            orientation=[o for o in observations.get("orientation_score", ()) if o.day <= day],
            orientation_baseline=snap.baselines.get("orientation_score"),
            education_years=recipient.education_years,
            reads_writes=recipient.reads_writes,
            recent_alerts=recent_alerts,
            alerted_results=alerted_results,
        ):
            payload = {"rule": hit.rule, "day": day.isoformat(), **hit.payload}
            if hit.result_id is not None:
                payload["result_id"] = str(hit.result_id)
                alerted_results.add((hit.kind, str(hit.result_id)))
            recent_alerts.append((hit.kind, day))
            session.add(
                Alert(
                    recipient_id=recipient.id,
                    kind=hit.kind,
                    severity=hit.severity,
                    created_at=min(at(day, 20), now),
                    payload=payload,
                )
            )
    await save_baselines(session, recipient, snap)


async def _reminders(
    session: AsyncSession,
    seed: int,
    rid: uuid.UUID,
    user_id: uuid.UUID,
    start: date,
    today: date,
    now: datetime,
) -> None:
    morning = Reminder(
        recipient_id=rid,
        kind="medication",
        title="Эртең мененки дары",
        drugs=[{"name": "Амлодипин", "dose": "5 мг"}, {"name": "Метформин", "dose": "500 мг"}],
        times=["08:00"],
        created_by=user_id,
        created_at=at(start, 0),
        updated_at=at(start, 0),
    )
    evening = Reminder(
        recipient_id=rid,
        kind="medication",
        title="Кечки дары",
        times=["20:00"],
        created_by=user_id,
        created_at=at(start, 0),
        updated_at=at(start, 0),
    )
    water = Reminder(
        recipient_id=rid,
        kind="water",
        title="Суу",
        times=["12:00"],
        created_by=user_id,
        created_at=at(start, 0),
        updated_at=at(start, 0),
    )
    session.add_all([morning, evening, water])
    await session.flush()
    for reminder, hour in ((morning, 8), (water, 12), (evening, 20)):
        rng = random.Random(f"{seed}:reminder:{hour}")  # noqa: S311 — данные демо
        late_ok = set(rng.sample(range(1 - LATE_DAYS, 1), round(LATE_DAYS * ADHERENCE_LATE)))
        early_ok = set(
            rng.sample(range(EARLY_ADHERENCE_PERIOD), round(EARLY_ADHERENCE_PERIOD * ADHERENCE_EARLY))
        )
        for offset in range(0, (start - today).days - 1, -1):
            day = today + timedelta(days=offset)
            when = at(day, hour)
            ok = offset in late_ok if offset > -LATE_DAYS else offset % EARLY_ADHERENCE_PERIOD in early_ok
            confirmation = when + timedelta(minutes=rng.randint(2, 25))
            escalation = when + timedelta(minutes=reminder.escalate_after_min)
            confirmed = escalated = None
            if when > now:
                status = "pending"
            elif ok and confirmation <= now:
                status, confirmed = "confirmed", confirmation
            elif not ok and escalation <= now:
                status, escalated = "missed", escalation
            else:
                status = "notified"
            event = ReminderEvent(
                id=uuid.uuid4(),
                reminder_id=reminder.id,
                recipient_id=rid,
                scheduled_for=when,
                status=status,
                notified_at=when if when <= now else None,
                confirmed_at=confirmed,
                confirmed_by="elder" if confirmed else None,
                escalated_at=escalated,
            )
            session.add(event)
            if escalated and offset > -14:
                acknowledged = when + timedelta(hours=2)
                session.add(
                    Alert(
                        recipient_id=rid,
                        kind="missed_reminder",
                        severity="warning",
                        payload={
                            "reminder_event_id": str(event.id),
                            "title": reminder.title,
                            "time": f"{hour:02d}:00",
                        },
                        created_at=escalated,
                        acknowledged_at=acknowledged if acknowledged <= now else None,
                        acknowledged_by=user_id if acknowledged <= now else None,
                    )
                )


async def _history(
    session: AsyncSession, seed: int, rid: uuid.UUID, start: date, today: date, now: datetime
) -> None:
    sessions: list[ElderSession] = []
    check_index = dict(zip(CHECK_DAYS, _demo_clocks(), strict=True))
    stable_days = (today - start).days - DECLINE_DAYS
    calendar = random.Random(f"{seed}:play-days")  # noqa: S311 — данные демо
    stable_play_days = set()
    for block in range(0, stable_days, PLAY_BLOCK_DAYS):
        # Первый день фиксирует начало 21-дневного окна нормы при любой длине истории.
        block_days = min(PLAY_BLOCK_DAYS, stable_days - block)
        played = round(block_days * GAMES_SHARE)
        if played:
            stable_play_days.add(block)
            stable_play_days.update(calendar.sample(range(block + 1, block + block_days), played - 1))
    for offset in range((start - today).days, 1):
        day = today + timedelta(days=offset)
        if offset in check_index:
            rng = random.Random(f"{seed}:check:{offset}")  # noqa: S311 — данные демо
            i = CHECK_DAYS.index(offset)
            drawing, result = check_index[offset]
            sessions.append(_monthly_check(session, rng, rid, day, i, drawing, result))
        elapsed = (day - start).days
        stable = offset < -DECLINE_DAYS
        if stable and elapsed not in stable_play_days:
            continue
        stream = f"stable:{elapsed}" if stable else f"games:{offset}"
        rng = random.Random(f"{seed}:{stream}")  # noqa: S311 — данные демо
        play_at = at(day, 10, rng.randint(0, 40))
        if play_at + timedelta(minutes=9) <= now and (stable or rng.random() < GAMES_SHARE):
            daily = ElderSession(
                id=uuid.uuid4(),
                recipient_id=rid,
                kind="daily",
                started_at=play_at,
                support_level="independent",
                context={"feeling": "good"},
                steps={name: "done" for name in ("sequence", "pairs", "trail")},
            )
            session.add(daily)
            sessions.append(daily)
            moment = play_at
            for game, metrics in game_metrics(rng, decline_z(offset)).items():
                finished = moment + timedelta(milliseconds=metrics["duration_ms"])
                session.add(
                    GameResult(
                        recipient_id=rid,
                        session_id=daily.id,
                        game=game,
                        counts_for_index=True,
                        metrics=metrics,
                        started_at=moment,
                        finished_at=finished,
                        local_day=day,
                        created_at=finished,
                    )
                )
                moment = finished + timedelta(seconds=20)
            daily.finished_at = finished
    # У объектов результатов нет ORM-связи с сессиями, поэтому сначала вставляем родительские строки.
    await session.flush(sessions)


def _demo_clocks() -> Iterable[tuple[ClockInput, ClockScoreResponse]]:
    fixtures: dict[int, list[tuple[ClockInput, ClockScoreResponse]]] = {}
    paths = sorted(CLOCK_FIXTURES.glob("*.json"))
    if paths:
        recognizer = load_recognizer()
        if recognizer is None:
            raise DemoSeedError("Для реальных демо-рисунков нужна модель распознавания цифр")
        for path in paths:
            drawing = ClockInput.model_validate_json(path.read_bytes())
            result = score_clock(drawing, recognizer, "ru", 10, True)
            fixtures.setdefault(result.total, []).append((drawing, result))
    synthetic = LabelHintRecognizer()
    for spec, total in zip(CLOCKS, CLOCK_TOTALS, strict=True):
        if supplied := fixtures.get(total):
            yield supplied.pop(0)
            continue
        drawing = make_clock(spec)
        result = score_clock(drawing, synthetic, "ru", 10, True)
        if result.total != total:
            raise DemoSeedError(f"Демо-рисунок часов: ожидалось {total}, получено {result.total}")
        yield drawing, result


def _monthly_check(
    session: AsyncSession,
    rng: random.Random,
    rid: uuid.UUID,
    day: date,
    i: int,
    drawing: ClockInput,
    result: ClockScoreResponse,
) -> ElderSession:
    started = at(day, 11)
    offset = CHECK_DAYS[i]
    steps = dict.fromkeys(("recall_encode", "clock", "recall", "orientation", "speech"), "done")
    steps["gds"] = "done" if offset in GDS_SCORES else "skipped"
    check = ElderSession(
        id=uuid.uuid4(),
        recipient_id=rid,
        kind="screening",
        started_at=started,
        finished_at=started + timedelta(minutes=12),
        support_level="independent",
        context={"feeling": "good", "glasses": True},
        steps=SessionFinish(steps=steps).steps,
    )
    session.add(check)
    session.add(
        ClockTest(
            recipient_id=rid,
            session_id=check.id,
            raw=drawing.model_dump(by_alias=True, mode="json"),
            thumbnail=clock_thumbnail(drawing),
            total=result.total,
            contour=result.contour.score,
            numbers=result.numbers.score,
            hands=result.hands.score,
            level=result.level,
            findings=[f.model_dump(mode="json") for f in result.findings],
            process=result.process.model_dump(mode="json"),
            detected=result.detected.model_dump(mode="json"),
            model_version=result.model_version,
            created_at=started + timedelta(minutes=2, seconds=result.process.total_time_s),
        )
    )
    _speech(session, rid, check.id, i, started + timedelta(minutes=5))
    recall_at = started + timedelta(minutes=7)
    recall = RecallMetrics(hits=RECALL_HITS[i], duration_ms=9000 + 1500 * (3 - RECALL_HITS[i]))
    recall_finished = recall_at + timedelta(milliseconds=recall.duration_ms)
    session.add(
        GameResult(
            recipient_id=rid,
            session_id=check.id,
            game="recall",
            counts_for_index=True,
            metrics=recall.model_dump(),
            started_at=recall_at,
            finished_at=recall_finished,
            local_day=day,
            created_at=recall_finished,
        )
    )
    orient_at = started + timedelta(seconds=20)
    orientation = OrientationMetrics(
        score=ORIENTATION[i],
        wrong=ORIENTATION_WRONG[i],
        answer_ms=[2500 + rng.randint(0, 1500) + 1500 * (5 - ORIENTATION[i]) for _ in range(5)],
    )
    orient_finished = orient_at + timedelta(milliseconds=sum(orientation.answer_ms))
    session.add(
        GameResult(
            recipient_id=rid,
            session_id=check.id,
            game="orientation",
            counts_for_index=True,
            metrics=orientation.model_dump(),
            started_at=orient_at,
            finished_at=orient_finished,
            local_day=day,
            created_at=orient_finished,
        )
    )
    if offset in GDS_SCORES:
        score = GDS_SCORES[offset]
        scored = {2, 4, 9, 10} if score == 4 else {4, 9}
        answers = {str(n): ("yes" if (n in scored) != (n in GDS_NO_SCORES) else "no") for n in range(1, 16)}
        session.add(
            Questionnaire(
                recipient_id=rid,
                kind="gds15",
                respondent="elder",
                session_id=check.id,
                answers=answers,
                score=float(score),
                valid=True,
                flags=[],
                created_at=started + timedelta(minutes=10),
            )
        )
    return check


# Синтетические расшифровки описания картинки из приложения А, на русском (ТЗ 8.3).
SPEECH_SAMPLES = (
    (
        (1, 2, 3, 4, 5, 7, 8, 9, 10, 13),
        21,
        1,
        0.90,
        "Бабушка наливает чай и смотрит на мальчика, а чай уже через край. "
        "Он сидит на яблоне и бросает яблоки девочке в корзину. "
        "Собака утащила лепёшку, дедушка заснул над газетой, казан кипит. На крыльце спит кошка.",
    ),
    (
        (1, 2, 4, 5, 7, 8, 9, 10, 14),
        22,
        1,
        0.87,
        "Это двор летом, горы видны. Мальчик на дереве бросает яблоки, девочка кладёт их в корзину. "
        "Бабушка разлила чай, пёс стащил хлеб, дедушка спит с газетой. Казан на огне кипит.",
    ),
    (
        (1, 4, 5, 7, 8, 9, 14),
        24,
        2,
        0.83,
        "Двор, на заднем плане горы. Бабушка, ну, наливает чай. "
        "Мальчик залез на дерево, бросает яблоки. Девочка собирает их в корзину. "
        "Пёс взял лепёшку, а дедушка дремлет с газетой.",
    ),
    (
        (1, 4, 7, 9, 14),
        25,
        3,
        0.76,
        "Во дворе бабушка наливает чай. И мальчик там, на дереве. "
        "А рядом девочка собирает яблоки. Ну, собирает в корзину. Дедушка спит, газета у него на коленях.",
    ),
    (
        (1, 4, 7),
        27,
        4,
        0.70,
        "Бабушка, вот, наливает чай. Там мальчик. Мальчик на дереве. "
        "А девочка… девочка яблоки собирает в корзину. И ещё что-то там, я не вижу.",
    ),
)


def _speech(
    session: AsyncSession, rid: uuid.UUID, session_id: uuid.UUID, index: int, started: datetime
) -> None:
    mentioned, span, long_pauses, mattr, transcript = SPEECH_SAMPLES[index]
    word_count = len(transcript.split())
    latency = 1.0 + 0.7 * index
    duration = span + latency
    session.add(
        SpeechTest(
            recipient_id=rid,
            session_id=session_id,
            task="picture",
            language="ru",
            duration_s=duration,
            status="ok",
            transcript=transcript,
            metrics={
                "word_count": word_count,
                "speech_span_s": span,
                "wpm": round(60 * word_count / span, 1),
                "initial_latency_s": latency,
                "long_pauses": long_pauses,
                "long_pauses_per_min": round(60 * long_pauses / span, 1),
                "mattr": mattr,
                "info_units_count": len(mentioned),
                "info_units_per_min": round(60 * len(mentioned) / span, 1),
            },
            info_units={
                "units": [{"id": f"U{number}", "mentioned": number in mentioned} for number in range(1, 15)]
            },
            created_at=started + timedelta(seconds=duration),
        )
    )


def _iqcode_answers(worse: int) -> dict[str, int]:
    marked = set(IQCODE_WORSE_ORDER[:worse])
    return {k: 4 if k in marked else 3 for k in obs_config.IQCODE_ITEMS}


def _observations(session: AsyncSession, rid: uuid.UUID, user_id: uuid.UUID, today: date) -> None:
    previous = None
    for offset, worse in sorted(IQCODE.items()):
        answers = _iqcode_answers(worse)
        result = score_iqcode(answers)
        session.add(
            Questionnaire(
                recipient_id=rid,
                kind="iqcode16",
                respondent="family",
                answered_by=user_id,
                answers=answers,
                score=result.score,
                valid=result.valid,
                flags=iqcode_flags(result, previous),
                created_at=at(today + timedelta(days=offset), 19),
            )
        )
        previous = result
    before = {a: "self" for a in obs_config.IADL_AREAS} | {"cooking": "never"}
    after = before | {"money": "light_help"}
    for offset, answers, prev in ((-118, before, None), (-1, after, before)):
        session.add(
            Questionnaire(
                recipient_id=rid,
                kind="iadl8",
                respondent="family",
                answered_by=user_id,
                answers=answers,
                score=float(score_iadl(answers).independent_count),
                valid=True,
                flags=iadl_flags(answers, prev),
                created_at=at(today + timedelta(days=offset), 19, 10),
            )
        )


JOURNAL: tuple[tuple[str, int, int, str | None], ...] = (
    ("repeats_questions", -27, 18, None),
    ("repeats_questions", -21, 13, None),
    ("repeats_questions", -14, 19, "Три раза спросила, какой сегодня день"),
    ("repeats_questions", -8, 12, None),
    ("repeats_questions", -2, 18, None),
    ("left_stove_gas", -12, 14, "Чайник выкипел"),
    ("got_lost", -3, 16, "Не нашла дорогу от рынка, позвонила соседка"),
    ("day_night", -18, 9, None),
    ("day_night", -6, 9, "Не спала до 3 ночи"),
)


def _journal(session: AsyncSession, rid: uuid.UUID, user_id: uuid.UUID, today: date) -> None:
    for kind, offset, hour, note in JOURNAL:
        session.add(
            JournalEntry(
                recipient_id=rid,
                author=user_id,
                kind=kind,
                occurred_at=at(today + timedelta(days=offset), hour, 20),
                note=note,
                created_at=at(today + timedelta(days=offset), hour, 45),
            )
        )


def _pings(now: datetime) -> Iterable[tuple[datetime, float, float]]:
    rng = random.Random(SEED + 1)  # noqa: S311 — демо-данные, не криптография
    moment = now - timedelta(hours=24)
    while moment < now - timedelta(minutes=10):
        yield moment, HOME_LAT + rng.uniform(-0.0008, 0.0008), HOME_LNG + rng.uniform(-0.0008, 0.0008)
        moment += timedelta(minutes=20)
    yield now - timedelta(minutes=10), HOME_LAT + 0.0003, HOME_LNG - 0.0002


def _alerts_and_places(session: AsyncSession, rid: uuid.UUID, today: date, now: datetime) -> None:
    fall_at = at(today - timedelta(days=10), 11, 32)
    session.add(
        Alert(
            recipient_id=rid,
            kind="fall",
            severity="info",
            created_at=fall_at,
            acknowledged_at=fall_at + timedelta(minutes=20),
            payload={"response": "confirmed_ok", "peak_g": 2.9},
        )
    )
    exit_at = at(today - timedelta(days=3), 16, 5)
    away = (HOME_LAT + 0.0071, HOME_LNG + 0.0036)
    session.add(
        Alert(
            recipient_id=rid,
            kind="geofence_exit",
            severity="warning",
            created_at=exit_at,
            acknowledged_at=exit_at + timedelta(minutes=12),
            payload={"lat": away[0], "lng": away[1], "accuracy": 18, "dist_m": 850},
        )
    )
    session.add(
        Alert(
            recipient_id=rid,
            kind="geofence_return",
            severity="info",
            created_at=exit_at + timedelta(minutes=40),
            payload={"lat": HOME_LAT, "lng": HOME_LNG, "accuracy": 15},
        )
    )
    for moment, lat, lng in _pings(now):
        session.add(LocationPing(recipient_id=rid, lat=lat, lng=lng, accuracy_m=20, created_at=moment))


# --- запуск -------------------------------------------------------------------------------------------


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="python -m app.scripts.seed_demo", description=__doc__.split("\n\n")[0]
    )
    parser.add_argument("--email", required=True)
    parser.add_argument("--password", required=True)
    parser.add_argument("--days", type=int, default=120)
    parser.add_argument("--reset", action="store_true", help="удалить демо-подопечного и создать заново")
    return parser.parse_args(argv)


async def _main(args: argparse.Namespace) -> DemoResult:
    settings = get_settings()
    admin = admin_for(settings)
    storage = (
        create_storage(settings.SUPABASE_URL, settings.SUPABASE_SECRET_KEY, settings.STORAGE_BUCKET)
        if isinstance(admin, SupabaseAuthAdmin)
        else None
    )
    engine = create_engine(settings)
    try:
        return await seed_demo(
            create_sessionmaker(engine),
            email=args.email,
            password=args.password,
            days=args.days,
            reset=args.reset,
            admin=admin,
            storage=storage,
        )
    finally:
        await engine.dispose()


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    args = parse_args(argv)
    if args.days < 120:
        logger.error("Задайте --days не меньше 120")
        return 2
    try:
        result = asyncio.run(_main(args))
    except DemoSeedError as exc:
        logger.error("%s", exc)
        return 1
    except (OSError, SQLAlchemyError, ValueError):
        logger.error("Не удалось записать демо-данные. Проверьте конфигурацию, миграции и доступность БД.")
        return 1
    if result.created:
        print(
            f"Демо готово за {result.seconds:.1f} с: подопечный {result.recipient_id}, "
            f"пользователь {result.user_id}"
        )
    else:
        print(f"Демо уже есть: подопечный {result.recipient_id}. Чтобы пересоздать — добавьте --reset")
    return 0


if __name__ == "__main__":
    sys.exit(main())
