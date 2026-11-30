"""Семья — наблюдения: Short IQCODE, повседневные дела, дневник (ТЗ 8.15, 10.3).

После опросника и записи в дневник пересчитываются сигналы (8.24); `sudden_confusion` сразу запускает R4.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterable
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, Body, Query, Request, Response
from sqlalchemy import and_, delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import CurrentUser, Member, Session, membership_for
from app.errors import AppError, not_found
from app.i18n import observations as texts
from app.i18n.findings import Lang
from app.models import CareCircleMember, CareRecipient, JournalEntry, Profile, Questionnaire
from app.models.enums import JOURNAL_KINDS
from app.schemas.observations import (
    IqcodeIn,
    JournalEntryOut,
    JournalIn,
    JournalKind,
    JournalPage,
    QuestionnaireDetail,
    QuestionnaireIn,
    QuestionnaireItem,
    QuestionnaireKind,
    QuestionnaireOut,
)
from app.services.acute import trigger_r4
from app.services.observations import config
from app.services.observations.iadl import iadl_flags, score_iadl
from app.services.observations.iqcode import iqcode_flags, score_iqcode
from app.services.observations.journal import JOURNAL_GROUPS
from app.services.signal_store import refresh_signals
from app.services.telegram import Outgoing, deliver

router = APIRouter(tags=["observations"])


async def _names(session: AsyncSession, ids: Iterable[uuid.UUID | None]) -> dict[uuid.UUID, str]:
    wanted = {i for i in ids if i is not None}
    if not wanted:
        return {}
    rows = await session.execute(select(Profile.id, Profile.full_name).where(Profile.id.in_(wanted)))
    return {pid: name for pid, name in rows.tuples()}


def _q_fields(row: Questionnaire, names: dict[uuid.UUID, str]) -> dict:
    return {
        "id": row.id,
        "kind": row.kind,
        "respondent": row.respondent,
        "answered_by": row.answered_by,
        "answered_by_name": names.get(row.answered_by) if row.answered_by else None,
        "score": row.score,
        "valid": row.valid,
        "flags": list(row.flags),
        "created_at": row.created_at,
    }


# --- опросники ---------------------------------------------------------------------------------------


@router.get("/recipients/{rid}/questionnaires", response_model=list[QuestionnaireOut])
async def list_questionnaires(
    rid: uuid.UUID, member: Member, session: Session, kind: QuestionnaireKind | None = None
) -> list[QuestionnaireOut]:
    query = select(Questionnaire).where(Questionnaire.recipient_id == rid)
    if kind is not None:
        query = query.where(Questionnaire.kind == kind)
    rows = list(
        await session.scalars(query.order_by(Questionnaire.created_at.desc(), Questionnaire.id.desc()))
    )
    names = await _names(session, (r.answered_by for r in rows))
    return [QuestionnaireOut(**_q_fields(r, names)) for r in rows]


async def _latest(session: AsyncSession, rid: uuid.UUID, kind: str, *where) -> Questionnaire | None:
    return await session.scalar(
        select(Questionnaire)
        .where(Questionnaire.recipient_id == rid, Questionnaire.kind == kind, *where)
        .order_by(Questionnaire.created_at.desc(), Questionnaire.id.desc())
        .limit(1)
    )


@router.post("/recipients/{rid}/questionnaires", response_model=QuestionnaireOut, status_code=201)
async def create_questionnaire(
    rid: uuid.UUID,
    body: Annotated[QuestionnaireIn, Body()],
    member: Member,
    session: Session,
    request: Request,
) -> QuestionnaireOut:
    """Подсчёт и флаги. Опросники одного подопечного идут по очереди: флаги зависят от предыдущего."""
    locked = await session.scalar(
        select(CareRecipient.id)
        .join(CareCircleMember, CareCircleMember.recipient_id == CareRecipient.id)
        .where(CareRecipient.id == rid, CareCircleMember.user_id == member.user_id)
        .with_for_update(of=(CareRecipient, CareCircleMember), key_share=True)
    )
    if locked is None:
        raise not_found()

    now = datetime.now(UTC)
    latest_at = await session.scalar(
        select(Questionnaire.created_at)
        .where(Questionnaire.recipient_id == rid)
        .order_by(Questionnaire.created_at.desc())
        .limit(1)
    )
    if latest_at is not None and now <= latest_at:
        # При совпадении или откате часов история сохраняет порядок расчёта флагов.
        now = latest_at + timedelta(microseconds=1)
    if isinstance(body, IqcodeIn):
        answers: dict = {k: body.answers[k] for k in config.IQCODE_ITEMS}
        result = score_iqcode(answers)
        # Рост считаем только относительно ответов того же родственника (ТЗ 8.15.1).
        prev_row = await _latest(
            session,
            rid,
            "iqcode16",
            Questionnaire.respondent == "family",
            Questionnaire.answered_by == member.user_id,
            Questionnaire.valid.is_(True),
        )
        previous = score_iqcode(prev_row.answers) if prev_row is not None else None
        score, valid, flags = result.score, result.valid, iqcode_flags(result, previous)
    else:
        answers = {a: body.answers[a] for a in config.IADL_AREAS}
        iadl = score_iadl(answers)
        # Потеря — относительно последнего опросника о человеке, кто бы его ни заполнял.
        prev_row = await _latest(session, rid, "iadl8", Questionnaire.respondent == "family")
        flags = iadl_flags(answers, prev_row.answers if prev_row is not None else None)
        score, valid = float(iadl.independent_count), iadl.valid
    row = Questionnaire(
        recipient_id=rid,
        kind=body.kind,
        respondent="family",
        answered_by=member.user_id,
        answers=answers,
        score=score,
        valid=valid,
        flags=flags,
        created_at=now,
    )
    session.add(row)
    await session.flush()
    out = QuestionnaireOut(**_q_fields(row, await _names(session, [member.user_id])))
    messages = await refresh_signals(session, rid, now)
    await session.commit()
    await deliver(session, request.app.state.telegram, messages)
    return out


def _lower_first(text: str) -> str:
    return text[:1].lower() + text[1:]


def _interpret(row: Questionnaire, lang: Lang) -> dict:
    summary = texts.SUMMARY[lang]
    answers: dict = row.answers or {}
    if row.kind == "iqcode16":
        item_texts = texts.IQCODE_ITEMS[lang]
        items = [QuestionnaireItem(key=k, text=item_texts[k], answer=answers[k]) for k in config.IQCODE_ITEMS]
        worse = [item_texts[k] for k in score_iqcode(answers).worse]
        if not row.valid:
            text = summary["iqcode_invalid"]
        elif "iqcode_threshold" in row.flags:
            text = summary["iqcode_threshold"]
        else:
            text = summary["iqcode_ok"]
        notes = [summary["iqcode_rise"]] if "iqcode_rise" in row.flags else []
        return {"items": items, "summary": text, "notes": notes, "worse": worse}
    if row.kind == "iadl8":
        area_texts = texts.IADL_AREAS[lang]
        items = [QuestionnaireItem(key=a, text=area_texts[a], answer=answers[a]) for a in config.IADL_AREAS]
        result = score_iadl(answers)
        text = (
            summary["iadl_count"].format(count=result.independent_count, total=result.applicable)
            if result.valid
            else summary["iadl_invalid"]
        )
        lost = [_lower_first(area_texts[f.split(":", 1)[1]]) for f in row.flags if f.startswith("iadl_loss:")]
        notes = [summary["iadl_loss"].format(areas=", ".join(lost))] if lost else []
        return {"items": items, "summary": text, "notes": notes, "worse": []}
    # gds15 (фаза 7): только ответы по пунктам.
    items = [QuestionnaireItem(key=str(k), text="", answer=v) for k, v in answers.items()]
    return {"items": items, "summary": "", "notes": [], "worse": []}


@router.get("/questionnaires/{qid}", response_model=QuestionnaireDetail)
async def get_questionnaire(
    qid: uuid.UUID, user: CurrentUser, session: Session, lang: Lang = "ru"
) -> QuestionnaireDetail:
    row = await session.get(Questionnaire, qid)
    if row is None:
        raise not_found()
    await membership_for(session, row.recipient_id, user.id)
    names = await _names(session, [row.answered_by])
    return QuestionnaireDetail(**_q_fields(row, names), **_interpret(row, lang))


# --- дневник -----------------------------------------------------------------------------------------


def _cursor(entry: JournalEntry) -> str:
    stamp = entry.occurred_at.astimezone(UTC).isoformat().replace("+00:00", "Z")
    return f"{stamp}~{entry.id}"


def _parse_cursor(value: str) -> tuple[datetime, uuid.UUID | None]:
    stamp, separator, raw_id = value.partition("~")
    try:
        moment = datetime.fromisoformat(stamp)
        if moment.tzinfo is None:
            raise ValueError("missing offset")
        return moment.astimezone(UTC), uuid.UUID(raw_id) if separator else None
    except (ValueError, OverflowError):
        raise AppError(422, "VALIDATION_ERROR", "Invalid cursor") from None


def _entry_out(entry: JournalEntry, name: str | None, user_id: uuid.UUID, is_owner: bool) -> JournalEntryOut:
    return JournalEntryOut(
        id=entry.id,
        kind=entry.kind,
        group=JOURNAL_GROUPS.get(entry.kind),
        occurred_at=entry.occurred_at,
        note=entry.note,
        author=entry.author,
        author_name=name,
        created_at=entry.created_at,
        can_delete=is_owner or entry.author == user_id,
    )


@router.get("/recipients/{rid}/journal", response_model=JournalPage)
async def list_journal(
    rid: uuid.UUID,
    member: Member,
    session: Session,
    kind: JournalKind | None = None,
    limit: Annotated[int, Query(ge=1, le=config.JOURNAL_PAGE_MAX)] = config.JOURNAL_PAGE_DEFAULT,
    before: Annotated[str | None, Query(max_length=100)] = None,
) -> JournalPage:
    query = (
        select(JournalEntry, Profile.full_name)
        .outerjoin(Profile, Profile.id == JournalEntry.author)
        .where(JournalEntry.recipient_id == rid)
    )
    if kind is not None:
        query = query.where(JournalEntry.kind == kind)
    if before is not None:
        moment, entry_id = _parse_cursor(before)
        if entry_id is None:
            query = query.where(JournalEntry.occurred_at < moment)
        else:  # одинаковое время у нескольких записей: продолжаем по id
            query = query.where(
                or_(
                    JournalEntry.occurred_at < moment,
                    and_(JournalEntry.occurred_at == moment, JournalEntry.id < entry_id),
                )
            )
    rows = (
        await session.execute(
            query.order_by(JournalEntry.occurred_at.desc(), JournalEntry.id.desc()).limit(limit + 1)
        )
    ).all()
    page, more = rows[:limit], len(rows) > limit

    now = datetime.now(UTC)
    since = now - timedelta(days=config.JOURNAL_COUNT_DAYS)
    counted = await session.execute(
        select(JournalEntry.kind, func.count())
        .where(JournalEntry.recipient_id == rid, JournalEntry.occurred_at.between(since, now))
        .group_by(JournalEntry.kind)
    )
    counts = dict.fromkeys(JOURNAL_KINDS, 0) | {k: n for k, n in counted.tuples()}
    return JournalPage(
        items=[_entry_out(e, name, member.user_id, member.is_owner) for e, name in page],
        counts_30d=counts,
        next_before=_cursor(page[-1][0]) if more else None,
    )


@router.post("/recipients/{rid}/journal", response_model=JournalEntryOut, status_code=201)
async def create_journal_entry(
    rid: uuid.UUID, body: JournalIn, member: Member, session: Session, request: Request
) -> JournalEntryOut:
    recipient = await session.scalar(
        select(CareRecipient)
        .join(CareCircleMember, CareCircleMember.recipient_id == CareRecipient.id)
        .where(CareRecipient.id == rid, CareCircleMember.user_id == member.user_id)
        .with_for_update(of=(CareRecipient, CareCircleMember), key_share=True)
    )
    if recipient is None:
        raise not_found()
    now = datetime.now(UTC)
    occurred_at = body.occurred_at or now
    if occurred_at > now + config.JOURNAL_FUTURE_SKEW or occurred_at < now - config.JOURNAL_MAX_AGE:
        raise AppError(
            422, "INVALID_OCCURRED_AT", "The date is outside the allowed range, including clock skew"
        )
    entry = JournalEntry(
        recipient_id=rid,
        author=member.user_id,
        kind=body.kind,
        occurred_at=occurred_at,
        note=body.note or None,
    )
    session.add(entry)
    await session.flush()
    await session.refresh(entry)
    names = await _names(session, [member.user_id])
    out = _entry_out(entry, names.get(member.user_id), member.user_id, member.is_owner)
    messages: list[Outgoing] = []
    if entry.kind == "sudden_confusion":  # R4 — сразу (ТЗ 8.24.4)
        payload = {"source": "journal", "entry_id": str(entry.id)}
        message = await trigger_r4(session, recipient, occurred_at=occurred_at, payload=payload, now=now)
        if message is not None:
            messages.append(message)
    messages += await refresh_signals(session, rid, now)
    await session.commit()
    await deliver(session, request.app.state.telegram, messages)
    return out


@router.delete("/journal/{entry_id}", status_code=204, response_class=Response)
async def delete_journal_entry(
    entry_id: uuid.UUID, user: CurrentUser, session: Session, request: Request
) -> Response:
    """Удалить запись может её автор или владелец круга; посторонний получает 404."""
    entry = await session.get(JournalEntry, entry_id)
    if entry is None:
        raise not_found()
    membership = await membership_for(session, entry.recipient_id, user.id)
    if entry.author != user.id and not membership.is_owner:
        raise AppError(
            403, "AUTHOR_OR_OWNER_ONLY", "Only the author or the circle owner can delete this entry"
        )
    recipient = await session.get(CareRecipient, entry.recipient_id, with_for_update={"key_share": True})
    if recipient is None:
        raise not_found()
    removed = await session.scalar(
        delete(JournalEntry).where(JournalEntry.id == entry_id).returning(JournalEntry.id)
    )
    if removed is None:  # параллельное удаление
        raise not_found()
    messages = await refresh_signals(session, recipient.id, datetime.now(UTC))
    await session.commit()
    await deliver(session, request.app.state.telegram, messages)
    return Response(status_code=204)
