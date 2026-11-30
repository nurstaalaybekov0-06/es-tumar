"""Границы входных форм наблюдений без обращения к БД."""

from datetime import datetime

import pytest
from pydantic import TypeAdapter, ValidationError

from app.schemas.observations import JournalIn, QuestionnaireIn
from app.services.observations.config import IADL_AREAS, IQCODE_ITEMS

questionnaire = TypeAdapter(QuestionnaireIn)


@pytest.mark.parametrize("value", [None, False, 1, "true"])
def test_iqcode_requires_json_true(value: object) -> None:
    body = {"kind": "iqcode16", "answers": dict.fromkeys(IQCODE_ITEMS, 3)}
    assert questionnaire.validate_python(body | {"knows_10_years": True}).knows_10_years is True
    with pytest.raises(ValidationError):
        questionnaire.validate_python(body | {"knows_10_years": value})


@pytest.mark.parametrize(
    ("kind", "keys", "answer"), [("iqcode16", IQCODE_ITEMS, "dk"), ("iadl8", IADL_AREAS, "never")]
)
def test_every_questionnaire_item_is_required(kind: str, keys: tuple[str, ...], answer: str) -> None:
    body = {"kind": kind, "knows_10_years": True}
    answers = dict.fromkeys(keys, answer)
    assert questionnaire.validate_python(body | {"answers": answers}).answers == answers
    del answers[keys[-1]]
    for incomplete in (answers, answers | {"unknown": answer}):
        with pytest.raises(ValidationError):
            questionnaire.validate_python(body | {"answers": incomplete})


def test_journal_note_length_is_checked_after_trimming() -> None:
    note = "ө" * 500
    assert JournalIn(kind="other", note=f" \t{note}\n ").note == note
    for bad_note in (note + "ө", " \x00 "):
        with pytest.raises(ValidationError):
            JournalIn(kind="other", note=bad_note)


def test_journal_datetime_requires_an_iso_datetime_with_offset() -> None:
    stamp = "2026-01-01T10:00:00+06:00"
    assert JournalIn(kind="other", occurred_at=stamp).occurred_at == datetime.fromisoformat(stamp)
    assert JournalIn(kind="other", occurred_at="2026-01-01t04:00:00z").occurred_at == datetime.fromisoformat(
        stamp
    )
    for invalid in ("2026-01-01T10:00:00", 1_796_054_400, "1796054400"):
        with pytest.raises(ValidationError):
            JournalIn.model_validate({"kind": "other", "occurred_at": invalid})
