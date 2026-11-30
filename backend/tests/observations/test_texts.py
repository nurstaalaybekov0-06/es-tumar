"""Тексты наблюдений: ru и ky с одинаковыми ключами, все пункты и области на месте."""

from __future__ import annotations

from app.i18n.observations import IADL_AREAS, IQCODE_ITEMS, SUMMARY
from app.models.enums import JOURNAL_KINDS
from app.services.observations import config
from app.services.observations.journal import JOURNAL_GROUPS


def test_ru_and_ky_have_same_keys() -> None:
    for texts in (IQCODE_ITEMS, IADL_AREAS, SUMMARY):
        assert set(texts["ru"]) == set(texts["ky"])
        assert all(v.strip() for lang in ("ru", "ky") for v in texts[lang].values())


def test_every_item_and_area_has_text() -> None:
    assert tuple(IQCODE_ITEMS["ru"]) == config.IQCODE_ITEMS
    assert tuple(IADL_AREAS["ru"]) == config.IADL_AREAS


def test_every_journal_kind_has_group() -> None:
    assert set(JOURNAL_GROUPS) == set(JOURNAL_KINDS)
