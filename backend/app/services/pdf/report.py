"""PDF-отчёт для врача (ТЗ 8.11): ReportLab + DejaVu Sans, графики matplotlib, рисунки часов из штрихов.

Чистая функция от `ReportData`: первая страница — сводка, которую врач прочитает за минуту
(сжимается, чтобы гарантированно уместиться на одном листе), дальше — разделы подробно.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable
from datetime import date, datetime
from io import BytesIO
from xml.sax.saxutils import escape
from zoneinfo import ZoneInfo

from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.lib.utils import simpleSplit
from reportlab.pdfgen.canvas import Canvas
from reportlab.platypus import (
    Flowable,
    Image,
    KeepInFrame,
    KeepTogether,
    PageBreak,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

from app.i18n import report as texts
from app.i18n.findings import Lang, level_text, render_finding
from app.i18n.observations import IADL_AREAS, IQCODE_ITEMS
from app.services.index.registry import DOMAINS, INDEX_MAX, INDEX_MIN, INDEX_POINTS_PER_SD
from app.services.observations import config as obs_config
from app.services.pdf import charts
from app.services.pdf.clock_render import render_clock, thumbnail_ok
from app.services.pdf.fonts import BOLD, REGULAR, register_fonts
from app.services.report import config
from app.services.report.data import (
    DAILY_GAMES,
    CheckRow,
    ClockRow,
    QuestionnaireRow,
    ReportData,
)

MARGIN = 15 * mm
PAGE_W, PAGE_H = A4
BODY_W = PAGE_W - 2 * MARGIN
FOOTER_H = 10 * mm
LOST_IADL = ("light_help", "full_help", "not_doing")
SPEECH_COLUMNS = ("word_count", "wpm", "long_pauses_per_min", "mattr", "info_units_count")
GRID = colors.HexColor("#bbbbbb")
HEADER_BG = colors.HexColor("#eef2f5")
ACCENT = colors.HexColor("#1f5f8b")
WARN = colors.HexColor("#b03a2e")


class _Styles:
    def __init__(self) -> None:
        base = ParagraphStyle("base", fontName=REGULAR, fontSize=9, leading=11.5, alignment=TA_LEFT)
        self.body = base
        self.small = ParagraphStyle("small", base, fontSize=7.5, leading=9.5)
        self.tiny = ParagraphStyle(
            "tiny", base, fontSize=6.5, leading=8.5, textColor=colors.HexColor("#444444")
        )
        self.title = ParagraphStyle("title", base, fontName=BOLD, fontSize=16, leading=20, textColor=ACCENT)
        self.h1 = ParagraphStyle(
            "h1", base, fontName=BOLD, fontSize=12, leading=15, spaceBefore=8, spaceAfter=4
        )
        self.h2 = ParagraphStyle(
            "h2", base, fontName=BOLD, fontSize=9.5, leading=12, spaceBefore=5, spaceAfter=1
        )
        self.warn = ParagraphStyle("warn", base, fontName=BOLD, textColor=WARN)
        self.cell = ParagraphStyle("cell", base, fontSize=8, leading=10)
        self.cell_bold = ParagraphStyle("cell_bold", self.cell, fontName=BOLD)


class _Report:
    def __init__(self, data: ReportData) -> None:
        self.d = data
        self.lang: Lang = data.lang
        self.tz = ZoneInfo(data.person.timezone)
        self.s = _Styles()

    # --- мелкие помощники ---------------------------------------------------------------------------------
    def t(self, key: str, **params: object) -> str:
        return texts.t(self.lang, key, **params)

    def p(self, text: str, style: ParagraphStyle | None = None) -> Paragraph:
        return Paragraph(text, style or self.s.body)

    def pe(self, text: str, style: ParagraphStyle | None = None) -> Paragraph:
        """Абзац из пользовательского текста (заметки семьи) — с экранированием разметки."""
        return Paragraph(escape(text), style or self.s.body)

    def local(self, moment: datetime) -> date:
        return moment.astimezone(self.tz).date()

    @staticmethod
    def full(day: date) -> str:
        return day.strftime("%d.%m.%Y")

    @staticmethod
    def short(day: date) -> str:
        return day.strftime("%d.%m")

    def dates(self, days: Iterable[date]) -> str:
        items = sorted(days)
        shown = ", ".join(self.short(d) for d in items[: config.DATES_SHOWN])
        rest = len(items) - config.DATES_SHOWN
        return f"{shown} {self.t('more_dates', count=rest)}" if rest > 0 else shown

    def yes_no(self, value: bool | None) -> str:
        return self.t("unknown") if value is None else self.t("yes" if value else "no")

    def table(
        self, rows: list[list[object]], widths: list[float], header: bool = True, zebra: bool = False
    ) -> Table:
        cells = [
            [
                self.p(escape(c), self.s.cell_bold if header and i == 0 else self.s.cell)
                if isinstance(c, str)
                else c
                for c in row
            ]
            for i, row in enumerate(rows)
        ]
        table = Table(cells, colWidths=widths, repeatRows=1 if header else 0, hAlign="LEFT")
        style = [
            ("GRID", (0, 0), (-1, -1), 0.4, GRID),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("LEFTPADDING", (0, 0), (-1, -1), 3),
            ("RIGHTPADDING", (0, 0), (-1, -1), 3),
            ("TOPPADDING", (0, 0), (-1, -1), 1.5),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 1.5),
        ]
        if header:
            style.append(("BACKGROUND", (0, 0), (-1, 0), HEADER_BG))
        table.setStyle(TableStyle(style))
        return table

    def valid(self, rows: list[QuestionnaireRow]) -> list[QuestionnaireRow]:
        return [r for r in rows if r.valid and r.score is not None]

    # --- первая страница ----------------------------------------------------------------------------------
    def summary(self) -> list[Flowable]:
        d, person = self.d, self.d.person
        out: list[Flowable] = [
            self.p(self.t("title"), self.s.title),
            self.p(self.t("disclaimer"), self.s.warn),
            Spacer(1, 3 * mm),
        ]
        if person.reads_writes is False:
            education = self.t("reads_writes_no")
        elif person.education_years is None:
            education = self.t("unknown")
        else:
            education = self.t("education_value", years=person.education_years)
        rows = [
            [self.t("full_name"), person.full_name, self.t("birth_year"), str(person.birth_year or "—")],
            [
                self.t("period"),
                self.t(
                    "period_value",
                    start=self.full(d.start),
                    end=self.full(d.end),
                    days=(d.end - d.start).days + 1,
                ),
                self.t("generated"),
                self.full(self.local(d.generated_at)),
            ],
            [
                self.t("education"),
                education,
                self.t("support_level"),
                texts.SUPPORT_LEVELS[self.lang][person.support_level],
            ],
            [
                self.t("glasses"),
                self.yes_no(person.wears_glasses),
                self.t("hearing_aid"),
                self.yes_no(person.hearing_aid),
            ],
        ]
        out.append(self.table(rows, [28 * mm, 67 * mm, 32 * mm, BODY_W - 127 * mm], header=False))

        out.append(self.p(self.t("signals"), self.s.h2))
        out.append(self.p(f"<b>{escape(self.t('signal_level', title=d.signals.title))}</b>"))
        for source in d.signals.sources:
            status = self.t(f"source_{source.status}")
            reasons = "; ".join(f"{escape(r.text)} ({self.short(r.date)})" for r in source.reasons)
            line = f"<b>{escape(source.title)}</b> — {status}" + (f": {reasons}" if reasons else "")
            out.append(self.p(line, self.s.small))

        out.append(self.p(self.t("iqcode"), self.s.h2))
        out += self.iqcode_summary()
        out.append(self.p(self.t("iadl"), self.s.h2))
        out.append(self.p(escape(self.iadl_summary()), self.s.small))
        out.append(self.p(self.t("journal"), self.s.h2))
        out += self.journal_summary()
        out.append(self.p(self.t("acute"), self.s.h2))
        acute = self.t("acute_yes", dates=self.dates(d.acute_days)) if d.acute_days else self.t("acute_no")
        out.append(self.p(acute, self.s.warn if d.acute_days else self.s.small))
        out.append(self.p(self.t("mood"), self.s.h2))
        gds = self.valid(d.gds)
        mood = (
            self.t(
                "mood_value",
                score=f"{gds[-1].score:g}",
                date=self.full(self.local(gds[-1].created_at)),
                threshold=obs_config.GDS_THRESHOLD,
            )
            if gds
            else self.t("mood_none")
        )
        out.append(self.p(mood, self.s.small))
        out.append(self.p(self.t("medications"), self.s.h2))
        out += self.medications_summary()
        frame = KeepInFrame(BODY_W, PAGE_H - 2 * MARGIN - FOOTER_H, out, mode="shrink")
        return [frame, PageBreak()]

    def iqcode_summary(self) -> list[Flowable]:
        rows = self.d.iqcode
        valid = self.valid(rows)
        if not rows:
            return [self.p(self.t("iqcode_none"), self.s.small)]
        out: list[Flowable] = []
        if valid:
            last = valid[-1]
            out.append(
                self.p(
                    self.t(
                        "iqcode_last",
                        score=f"{last.score:.2f}",
                        date=self.full(self.local(last.created_at)),
                        threshold=obs_config.IQCODE_THRESHOLD,
                    ),
                    self.s.small,
                )
            )
        history = [
            f"{self.full(self.local(r.created_at))} — "
            + (f"{r.score:.2f}" if r.valid and r.score is not None else self.t("iqcode_invalid_mark"))
            for r in rows
        ]
        out.append(self.p(escape(self.t("iqcode_history", items="; ".join(history))), self.s.small))
        return out

    def iadl_lost(self) -> dict[str, date]:
        """Области, где самостоятельность потеряна в последнем опроснике, и с какой даты."""
        since: dict[str, date] = {}
        for row in self.valid(self.d.iadl) or self.d.iadl:
            day = self.local(row.created_at)
            for area in obs_config.IADL_AREAS:
                if row.answers.get(area) in LOST_IADL:
                    since.setdefault(area, day)
                else:
                    since.pop(area, None)
        return since

    def iadl_summary(self) -> str:
        if not self.d.iadl:
            return self.t("iadl_none")
        lost = self.iadl_lost()
        if not lost:
            return self.t("iadl_none_lost", date=self.full(self.local(self.d.iadl[-1].created_at)))
        names = IADL_AREAS[self.lang]
        areas = ", ".join(
            self.t("iadl_since", area=names[a], date=self.full(day))
            for a, day in sorted(lost.items(), key=lambda x: x[1])
        )
        return self.t("iadl_lost", areas=areas)

    def journal_summary(self) -> list[Flowable]:
        if not self.d.journal:
            return [self.p(self.t("journal_none"), self.s.small)]
        by_kind: dict[str, list[date]] = defaultdict(list)
        for row in self.d.journal:
            by_kind[row.kind].append(self.local(row.occurred_at))
        top = sorted(by_kind.items(), key=lambda kv: (-len(kv[1]), kv[0]))[: config.SUMMARY_JOURNAL_TOP]
        names = texts.JOURNAL_KINDS[self.lang]
        return [
            self.p(
                escape(
                    self.t(
                        "journal_item",
                        kind=names[kind],
                        count=len(days),
                        times=texts.times(self.lang, len(days)),
                        dates=self.dates(days),
                    )
                ),
                self.s.small,
            )
            for kind, days in top
        ]

    def drugs_text(self, drugs: tuple[tuple[str, str | None], ...], note: str | None) -> str:
        parts = [f"{name} {dose}".strip() if dose else name for name, dose in drugs if name]
        if note:
            parts.append(note)
        return "; ".join(parts) or "—"

    def days_text(self, days: tuple[int, ...]) -> str:
        if len(set(days)) >= 7 or not days:
            return self.t("every_day")
        names = texts.WEEKDAYS[self.lang]
        return ", ".join(names[day - 1] for day in days if 1 <= day <= 7)

    def medications_summary(self) -> list[Flowable]:
        meds = self.d.medications
        if not meds:
            return [self.p(self.t("medications_none"), self.s.small)]
        rows: list[list[object]] = [[self.t("reminder"), self.t("drugs"), self.t("times"), self.t("days")]]
        rows += [
            [
                m.title,
                self.drugs_text(m.drugs, m.dose_note),
                ", ".join(m.times),
                self.days_text(m.days_of_week),
            ]
            for m in meds
        ]

        def percent(value: int | None) -> str:
            return f"{value}%" if value is not None else self.t("no_data")

        return [
            self.table(rows, [40 * mm, 75 * mm, 30 * mm, BODY_W - 145 * mm]),
            Spacer(1, 1.5 * mm),
            self.p(
                self.t(
                    "adherence", week=percent(self.d.adherence_week), month=percent(self.d.adherence_month)
                ),
                self.s.small,
            ),
        ]

    # --- разделы ------------------------------------------------------------------------------------------
    def events(self) -> list[Flowable]:
        out: list[Flowable] = [self.p(self.t("s_events"), self.s.h1)]
        by_kind: dict[str, list[date]] = defaultdict(list)
        for event in self.d.events:
            by_kind[event.kind].append(self.local(event.at))
        order = [*config.EVENT_KINDS, "card_view"]
        if not by_kind:
            return [*out, self.p(self.t("events_none"), self.s.small)]
        names = texts.EVENT_KINDS[self.lang]
        rows: list[list[object]] = [[self.t("event_kind"), self.t("count"), self.t("dates")]]
        rows += [
            [names[kind], str(len(by_kind[kind])), self.dates(by_kind[kind])]
            for kind in order
            if kind in by_kind
        ]
        return [*out, self.table(rows, [80 * mm, 18 * mm, BODY_W - 98 * mm])]

    def index(self) -> list[Flowable]:
        out: list[Flowable] = [self.p(self.t("s_index"), self.s.h1)]
        points = [(p.day, float(p.value)) for p in self.d.index if p.value is not None]
        if not points:
            return [*out, self.p(self.t("index_none"), self.s.small)]
        width = BODY_W
        height = width * config.CHART_SIZE[1] / config.CHART_SIZE[0]
        png = charts.index_chart(
            points,
            [c.day for c in self.d.mode_changes],
            [e.day for e in self.d.excluded],
            self.d.start,
            self.d.end,
            self.t("index_axis"),
        )
        out += [Image(BytesIO(png), width=width, height=height), self.p(self.t("index_note"), self.s.tiny)]
        names = texts.DOMAINS[self.lang]
        series: dict[str, list[tuple[date, float]]] = {names[d]: [] for d in DOMAINS}
        for point in self.d.index:
            for domain, item in point.domains.items():
                z = item.get("z") if isinstance(item, dict) else None
                if domain in DOMAINS and isinstance(z, int | float):
                    value = min(INDEX_MAX, max(INDEX_MIN, 100 + INDEX_POINTS_PER_SD * float(z)))
                    series[names[domain]].append((point.day, value))
        png = charts.domains_chart(series, self.d.start, self.d.end, self.t("domains_title"))
        out.append(Image(BytesIO(png), width=width, height=height))
        if self.d.mode_changes:
            levels = texts.SUPPORT_LEVELS[self.lang]
            items = ", ".join(
                f"{self.short(c.day)} → {levels.get(c.level, c.level)}" for c in self.d.mode_changes
            )
            out.append(self.p(escape(self.t("mode_changes", items=items)), self.s.small))
        if self.d.excluded:
            out.append(
                self.p(self.t("excluded", items=self.dates(e.day for e in self.d.excluded)), self.s.small)
            )
        return out

    def clock_block(self, row: ClockRow) -> Flowable:
        lines = [
            f"<b>{self.full(self.local(row.created_at))}</b>",
            escape(
                self.t(
                    "clock_scores", total=row.total, contour=row.contour, numbers=row.numbers, hands=row.hands
                )
            ),
        ]
        if row.level:
            lines.append(escape(level_text(row.level, self.lang)))
        elif self.d.education_limited:
            lines.append(f"<i>{escape(level_text('education_low', self.lang))}</i>")
        for finding in row.findings:
            code = finding.get("code")
            if isinstance(code, str) and not code.endswith("_OK"):
                lines.append("• " + escape(render_finding(code, finding.get("params") or {}, self.lang)))
        side = 42 * mm
        image: Flowable = (
            Image(BytesIO(render_clock(row.raw, row.detected)), width=side, height=side)
            if thumbnail_ok(row.raw)
            else Spacer(side, side)
        )
        table = Table(
            [[image, self.p("<br/>".join(lines), self.s.cell)]],
            colWidths=[side + 4 * mm, BODY_W - side - 4 * mm],
        )
        table.setStyle(
            TableStyle(
                [
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("LINEBELOW", (0, 0), (-1, -1), 0.4, GRID),
                    ("LEFTPADDING", (0, 0), (-1, -1), 0),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                ]
            )
        )
        return KeepTogether(table)

    def clock(self) -> list[Flowable]:
        out: list[Flowable] = [self.p(self.t("s_clock"), self.s.h1)]
        if not self.d.clock:
            return [*out, self.p(self.t("clock_none"), self.s.small)]
        if self.d.education_limited:
            out.append(self.p(escape(level_text("education_low", self.lang)), self.s.warn))
        out.append(self.p(self.t("clock_legend"), self.s.tiny))
        out += [self.clock_block(row) for row in self.d.clock]
        return out

    def checks(self) -> list[Flowable]:
        out: list[Flowable] = [self.p(self.t("s_checks"), self.s.h1)]
        if not self.d.checks:
            return [*out, self.p(self.t("checks_none"), self.s.small)]
        by_day: dict[date, dict[str, CheckRow]] = defaultdict(dict)
        for check in self.d.checks:
            by_day[check.day][check.kind] = check
        items = texts.ORIENTATION_ITEMS[self.lang]

        def cell(check: CheckRow | None) -> str:
            if check is None or check.value is None:
                return "—"
            value = f"{check.value}/{check.max}" if check.max else str(check.value)
            if check.wrong:
                value += ". " + self.t("wrong", items=", ".join(items.get(w, w) for w in check.wrong))
            return value

        rows: list[list[object]] = [
            [self.t("date"), self.t("orientation"), self.t("recall"), self.t("animals")]
        ]
        rows += [
            [
                self.full(day),
                cell(kinds.get("orientation")),
                cell(kinds.get("recall")),
                cell(kinds.get("animals")),
            ]
            for day, kinds in sorted(by_day.items())
        ]
        return [*out, self.table(rows, [28 * mm, 82 * mm, 32 * mm, BODY_W - 142 * mm])]

    def speech(self) -> list[Flowable]:
        out: list[Flowable] = [self.p(self.t("s_speech"), self.s.h1)]
        if not self.d.speech:
            return [*out, self.p(self.t("speech_none"), self.s.small)]
        header = [
            "date",
            "speech_status",
            "speech_words",
            "speech_wpm",
            "speech_pauses",
            "speech_mattr",
            "speech_units",
        ]
        rows: list[list[object]] = [[self.t(k) for k in header]]
        for test in self.d.speech:
            values = []
            for key in SPEECH_COLUMNS:
                value = test.metrics.get(key)
                values.append(
                    f"{value:g}" if isinstance(value, int | float) and not isinstance(value, bool) else "—"
                )
            status = texts.SPEECH_STATUSES[self.lang].get(test.status, test.status)
            rows.append([self.full(self.local(test.created_at)), status, *values])
        width = (BODY_W - 28 * mm - 24 * mm) / len(SPEECH_COLUMNS)
        out.append(self.table(rows, [28 * mm, 24 * mm, *[width] * len(SPEECH_COLUMNS)]))
        last = next((s for s in reversed(self.d.speech) if s.status == "ok" and s.transcript), None)
        if last is not None and last.transcript:
            fragment = last.transcript[: config.TRANSCRIPT_FRAGMENT_CHARS]
            if len(last.transcript) > config.TRANSCRIPT_FRAGMENT_CHARS:
                fragment = fragment.rstrip() + "…"
            heading = self.t("speech_fragment", date=self.full(self.local(last.created_at)))
            out.append(
                KeepTogether(
                    [Spacer(1, 2 * mm), self.p(heading, self.s.small), self.pe(f"«{fragment}»", self.s.small)]
                )
            )
        return out

    def games(self) -> list[Flowable]:
        out: list[Flowable] = [self.p(self.t("s_games"), self.s.h1)]
        if not self.d.game_weeks:
            return [*out, self.p(self.t("games_none"), self.s.small)]
        names = texts.GAMES[self.lang]
        rows: list[list[object]] = [[self.t("week"), *[names[g] for g in DAILY_GAMES]]]
        rows += [
            [
                self.full(week.week_start),
                *[f"{week.medians[g]:g}" if g in week.medians else "—" for g in DAILY_GAMES],
            ]
            for week in self.d.game_weeks
        ]
        width = (BODY_W - 28 * mm) / len(DAILY_GAMES)
        return [*out, self.table(rows, [28 * mm, *[width] * len(DAILY_GAMES)])]

    def observations(self) -> list[Flowable]:
        out: list[Flowable] = [self.p(self.t("s_observations"), self.s.h1)]
        iq = self.valid(self.d.iqcode) or self.d.iqcode
        out.append(self.p(self.t("iqcode_items"), self.s.h2))
        if not iq:
            out.append(self.p(self.t("iqcode_none"), self.s.small))
        else:
            picked = [iq[0]] if len(iq) == 1 else [iq[0], iq[-1]]
            header: list[object] = [self.t("item")]
            header += [
                self.t("first" if i == 0 else "last", date=self.full(self.local(r.created_at)))
                for i, r in enumerate(picked)
            ]
            items = IQCODE_ITEMS[self.lang]
            dont_know = texts.IQCODE_ANSWERS[self.lang]["dk"]
            rows: list[list[object]] = [header]
            for key in obs_config.IQCODE_ITEMS:
                answers = []
                for r in picked:
                    value = r.answers.get(key)
                    answers.append(dont_know if value == obs_config.IQCODE_DONT_KNOW else str(value or "—"))
                rows.append([f"{key}. {items[key]}", *answers])
            answer_w = 28 * mm
            out.append(self.table(rows, [BODY_W - answer_w * len(picked), *[answer_w] * len(picked)]))

        out.append(self.p(self.t("iadl_table"), self.s.h2))
        iadl = self.d.iadl
        if not iadl:
            out.append(self.p(self.t("iadl_none"), self.s.small))
        else:
            picked = [iadl[0]] if len(iadl) == 1 else [iadl[0], iadl[-1]]
            header = [self.t("area")]
            header += [
                self.t("first" if i == 0 else "last", date=self.full(self.local(r.created_at)))
                for i, r in enumerate(picked)
            ]
            areas, answers_text = IADL_AREAS[self.lang], texts.IADL_ANSWERS[self.lang]
            rows = [header]
            for area in obs_config.IADL_AREAS:
                rows.append([areas[area], *[answers_text.get(str(r.answers.get(area)), "—") for r in picked]])
            answer_w = 45 * mm
            out.append(self.table(rows, [BODY_W - answer_w * len(picked), *[answer_w] * len(picked)]))

        out.append(self.p(self.t("journal_table"), self.s.h2))
        journal = self.d.journal
        if not journal:
            out.append(self.p(self.t("journal_none"), self.s.small))
        else:
            shown = journal[-config.JOURNAL_ROWS_MAX :]
            names = texts.JOURNAL_KINDS[self.lang]
            rows = [[self.t("date"), self.t("event_kind"), self.t("note")]]
            rows += [
                [self.full(self.local(j.occurred_at)), names[j.kind], j.note or ""] for j in reversed(shown)
            ]
            out.append(self.table(rows, [24 * mm, 70 * mm, BODY_W - 94 * mm]))
            if len(journal) > len(shown):
                out.append(self.p(self.t("journal_more", shown=len(shown), total=len(journal)), self.s.tiny))
        return out

    def medications(self) -> list[Flowable]:
        out: list[Flowable] = [self.p(self.t("s_medications"), self.s.h1)]
        if not self.d.reminders:
            out.append(self.p(self.t("reminders_none"), self.s.small))
        else:
            kinds = texts.REMINDER_KINDS[self.lang]
            rows: list[list[object]] = [
                [self.t("reminder"), self.t("drugs"), self.t("times"), self.t("days")]
            ]
            rows += [
                [
                    f"{r.title} ({kinds[r.kind]})",
                    self.drugs_text(r.drugs, r.dose_note),
                    ", ".join(r.times),
                    self.days_text(r.days_of_week),
                ]
                for r in self.d.reminders
            ]
            out.append(self.table(rows, [50 * mm, 65 * mm, 30 * mm, BODY_W - 145 * mm]))
        out.append(Spacer(1, 3 * mm))
        if not self.d.adherence_weeks:
            return [*out, self.p(self.t("adherence_none"), self.s.small)]
        rows = [[self.t("week"), self.t("confirmed"), self.t("missed"), self.t("share")]]
        for week in self.d.adherence_weeks:
            total = week.confirmed + week.missed
            share = f"{round(100 * week.confirmed / total)}%" if total else "—"
            rows.append([self.full(week.week_start), str(week.confirmed), str(week.missed), share])
        return [*out, self.table(rows, [35 * mm, 30 * mm, 30 * mm, 25 * mm])]

    def method(self) -> list[Flowable]:
        return [self.p(self.t("s_method"), self.s.h1), self.p(escape(self.t("method")), self.s.tiny)]

    # --- сборка -------------------------------------------------------------------------------------------
    def footer(self, canvas: Canvas, doc: SimpleDocTemplate) -> None:
        canvas.saveState()
        canvas.setFont(REGULAR, 6.5)
        canvas.setFillColor(colors.HexColor("#555555"))
        y = MARGIN / 2 + 6.5 * 1.2
        for line in simpleSplit(self.t("product_note"), REGULAR, 6.5, BODY_W - 20 * mm):
            canvas.drawString(MARGIN, y, line)
            y -= 6.5 * 1.2
        canvas.drawRightString(PAGE_W - MARGIN, MARGIN / 2 + 6.5 * 1.2, self.t("page", page=doc.page))
        canvas.restoreState()

    def build(self) -> bytes:
        out = BytesIO()
        doc = SimpleDocTemplate(
            out,
            pagesize=A4,
            leftMargin=MARGIN,
            rightMargin=MARGIN,
            topMargin=MARGIN,
            bottomMargin=MARGIN + FOOTER_H / 2,
            title=self.t("title"),
            author="Эс",
        )
        story: list[Flowable] = [
            *self.summary(),
            *self.events(),
            *self.index(),
            *self.clock(),
            *self.checks(),
            *self.speech(),
            *self.games(),
            *self.observations(),
            *self.medications(),
            *self.method(),
        ]
        doc.build(story, onFirstPage=self.footer, onLaterPages=self.footer)
        return out.getvalue()


def render_report(data: ReportData) -> bytes:
    register_fonts()
    return _Report(data).build()
