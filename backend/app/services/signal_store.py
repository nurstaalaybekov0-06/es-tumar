"""Сигналы в БД: факты для расчёта, сохранение уровня и сообщение при повышении (ТЗ 8.24.1–8.24.2).

Пересчёт — после результата, опросника и записи дневника, при закрытии острого окна и в ежедневном тике (4.2).
`refresh_signals` ничего не отправляет сам: вызывающий коммитит и передаёт сообщения в `telegram.deliver`.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Alert, CareRecipient, JournalEntry, Questionnaire, Reminder, ReminderEvent
from app.services import signals
from app.services.signals import AlertFact, Facts, JournalFact, QuestionnaireFact, SignalResult, evaluate
from app.services.telegram import Outgoing

SIGNAL_ALERT_KINDS = (
    "decline",
    "clock_drop",
    "geofence_exit",
    "lost",
    "lost_found",
    "checkin_missed",
    "fall",
    "acute_change",
)


async def load_facts(session: AsyncSession, recipient_id: uuid.UUID, now: datetime) -> Facts:
    since = now - signals.WINDOW
    alerts = await session.execute(
        select(Alert.kind, Alert.severity, Alert.created_at, Alert.payload).where(
            Alert.recipient_id == recipient_id,
            Alert.kind.in_(SIGNAL_ALERT_KINDS),
            Alert.created_at >= since,
            Alert.created_at <= now,
        )
    )
    questionnaires = await session.execute(
        select(
            Questionnaire.kind,
            Questionnaire.created_at,
            Questionnaire.valid,
            Questionnaire.score,
            Questionnaire.flags,
        ).where(
            Questionnaire.recipient_id == recipient_id,
            Questionnaire.created_at >= since,
            Questionnaire.created_at <= now,
        )
    )
    journal = await session.execute(
        select(JournalEntry.kind, JournalEntry.occurred_at).where(
            JournalEntry.recipient_id == recipient_id,
            JournalEntry.occurred_at >= since,
            JournalEntry.occurred_at <= now,
        )
    )
    # Соблюдение режима лекарств за 30 дней: подтверждённые из всех событий с исходом.
    medication = (
        await session.execute(
            select(
                func.count().filter(ReminderEvent.status == "confirmed"),
                func.count().filter(ReminderEvent.status.in_(("confirmed", "missed"))),
            )
            .join(Reminder, Reminder.id == ReminderEvent.reminder_id)
            .where(
                ReminderEvent.recipient_id == recipient_id,
                Reminder.kind == "medication",
                ReminderEvent.scheduled_for >= now - signals.MEDICATION_WINDOW,
                ReminderEvent.scheduled_for <= now,
            )
        )
    ).one()
    return Facts(
        alerts=tuple(
            AlertFact(kind, severity, created_at, resolved=bool((payload or {}).get("resolved_at")))
            for kind, severity, created_at, payload in alerts.tuples()
        ),
        questionnaires=tuple(
            QuestionnaireFact(kind, created_at, valid, score, tuple(flags or ()))
            for kind, created_at, valid, score, flags in questionnaires.tuples()
        ),
        journal=tuple(JournalFact(kind, occurred_at) for kind, occurred_at in journal.tuples()),
        medication=(int(medication[0] or 0), int(medication[1] or 0)),
    )


async def compute(session: AsyncSession, recipient: CareRecipient, now: datetime) -> SignalResult:
    facts = await load_facts(session, recipient.id, now)
    return evaluate(
        facts,
        support_level=recipient.support_level,
        education_years=recipient.education_years,
        timezone=recipient.timezone,
        now=now,
    )


async def refresh_signals(session: AsyncSession, recipient_id: uuid.UUID, now: datetime) -> list[Outgoing]:
    """Пересчитать и сохранить уровень. Повышение — одно сообщение, понижение — ни одного (ТЗ 8.24.2).

    - `urgent`: сообщение уже отправило правило R4 (`acute_change`) — второго не шлём;
    - `visit` и выше с причиной в наблюдениях семьи: тревога `observation_flag` и её сообщение;
    - иначе: сообщение о новом уровне (тревоги источников уже существуют).
    """
    recipient = await session.get(CareRecipient, recipient_id, with_for_update=True)
    if recipient is None:
        return []
    result = await compute(session, recipient, now)
    previous = recipient.signal_level
    recipient.signal_level = result.level
    recipient.signals = result.to_json(now)
    if signals.level_rank(result.level) <= signals.level_rank(previous) or result.level == "urgent":
        return []
    observations = result.sources["observations"]
    if signals.level_rank(result.level) >= signals.level_rank("visit") and observations.status == "warn":
        reasons = [r.to_json() for r in observations.reasons]
        alert = Alert(
            recipient_id=recipient_id,
            kind="observation_flag",
            severity="warning",
            payload={"level": result.level, "reasons": reasons},
            created_at=now,
        )
        session.add(alert)
        await session.flush()
        return [Outgoing(recipient_id, "observation_flag", {"reasons": reasons}, alert.id)]
    reasons = [r.to_json() for s in result.sources.values() if s.status == "warn" for r in s.reasons]
    return [Outgoing(recipient_id, "signal_level_up", {"level": result.level, "reasons": reasons})]
