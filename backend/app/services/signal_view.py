"""Сводка сигналов 8.24 для кабинета, PDF-отчёта и страницы врача: уровень и 4 источника с текстами."""

from __future__ import annotations

from datetime import date, datetime

from app.i18n import signals as texts
from app.i18n.findings import Lang
from app.models import CareRecipient
from app.schemas.signals import SignalReasonOut, SignalSourceOut, SignalsOut
from app.services.acute import active_window_until
from app.services.sessions import local_day
from app.services.signals import SOURCES, stored_level_at


def signals_view(recipient: CareRecipient, stored: dict, lang: Lang, now: datetime) -> SignalsOut:
    level = stored_level_at(stored, now)
    title, text = texts.LEVELS[lang][level]
    sources = []
    for key in SOURCES:
        raw = (stored.get("sources") or {}).get(key) or {"status": "ok", "reasons": []}
        reasons = [
            SignalReasonOut(
                code=r["code"],
                date=date.fromisoformat(r["date"]),
                strong=bool(r.get("strong")),
                text=texts.reason_text(lang, r),
            )
            for r in raw.get("reasons", [])
        ]
        sources.append(
            SignalSourceOut(key=key, status=raw["status"], title=texts.SOURCES[lang][key], reasons=reasons)
        )
    computed = stored.get("computed_at")
    acute = stored.get("acute_since")
    return SignalsOut(
        level=level,
        title=title,
        text=text,
        computed_at=datetime.fromisoformat(computed) if computed else None,
        sources=sources,
        acute_since=datetime.fromisoformat(acute) if level == "urgent" and acute else None,
        acute_window_until=active_window_until(
            recipient.acute_window_until, local_day(now, recipient.timezone)
        ),
    )
