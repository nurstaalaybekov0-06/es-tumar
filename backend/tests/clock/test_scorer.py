"""Задача 1.5: итоговая оценка — все 22 случая ТЗ 15.2, уровни и образование (8.1.8), процесс, тексты."""

from __future__ import annotations

import math
import time

import pytest

from app.i18n.findings import FINDINGS, LANGS, LEVEL_TEXTS, format_numbers, render_finding
from app.schemas.clock import ClockScoreResponse
from app.services.clock import config as cfg
from app.services.clock.recognizer import LabelHintRecognizer
from app.services.clock.scorer import level_for, score_clock
from app.services.clock.synthetic import ClockSpec, HandSpec, make_clock
from app.services.clock.types import ClockInput

HOUR = HandSpec(335.0, 0.5)
MINUTE = HandSpec(60.0, 0.75)


def score(spec: ClockSpec, **kw) -> ClockScoreResponse:
    return score_clock(make_clock(spec), LabelHintRecognizer(), **kw)


def codes(res: ClockScoreResponse) -> set[str]:
    return {f.code for f in res.findings}


def sub(res: ClockScoreResponse) -> tuple[int, int, int]:
    return res.contour.score, res.numbers.score, res.hands.score


# --- 22 случая ТЗ 15.2 --------------------------------------------------------------------------

CASES: list[tuple[str, ClockSpec, dict]] = [
    ("01 идеальные часы", ClockSpec(), {"sub": (2, 4, 4), "total": 10}),
    (
        "02 нет 4 и 9",
        ClockSpec(missing=frozenset({4, 9})),
        {"numbers": 2, "total": 8, "code": "NUMBERS_MISSING"},
    ),
    (
        "03 минутная на 10",
        ClockSpec(hands=(HOUR, HandSpec(300.0, 0.75))),
        {"hands": 2, "code": "HAND_MINUTE_AT_10"},
    ),
    (
        "04 равная длина",
        ClockSpec(hands=(HandSpec(335, 0.65), HandSpec(60, 0.65))),
        {"hands": 3, "code": "HANDS_SIZE_EQUAL"},
    ),
    ("05 часовая на 352°", ClockSpec(hands=(HandSpec(352.0, 0.5), MINUTE)), {"hands": 3}),
    ("06 одна стрелка", ClockSpec(hands=(MINUTE,)), {"hands": 1}),
    ("07 нет стрелок", ClockSpec(hands=()), {"hands": 0}),
    ("08 против часовой", ClockSpec(ccw=True), {"numbers": 2, "code": "NUMBERS_CCW"}),
    ("09 правая половина", ClockSpec(half="right"), {"numbers": 2, "code": "NUMBERS_CROWDED"}),
    (
        "10 пять за кругом",
        ClockSpec(radius_overrides=dict.fromkeys((1, 3, 5, 7, 9), 1.35)),
        {"numbers": 2, "code": "NUMBERS_OUTSIDE"},
    ),
    (
        "11 незамкнутый круг",
        ClockSpec(contour="arc", arc_deg=270),
        {"contour": 1, "code": "CONTOUR_NOT_CLOSED"},
    ),
    ("12 нет контура", ClockSpec(contour="none"), {"sub": (0, 4, 4)}),
    (
        "13 эллипс",
        ClockSpec(contour="ellipse", ellipse_aspect=0.7),
        {"contour": 1, "code": "CONTOUR_DISTORTED"},
    ),
    ("14 галочка", ClockSpec(hands_style="tick"), {"hands": 4}),
    (
        "15 наконечники",
        ClockSpec(hands=(HandSpec(335, 0.5, arrowhead=True), HandSpec(60, 0.75, arrowhead=True))),
        {"hands": 4},
    ),
    ("16 12 дважды", ClockSpec(duplicates=(12,)), {"numbers": 2, "code": "NUMBERS_DUPLICATE"}),
    ("17 отменённые штрихи", ClockSpec(undo_strokes=3), {"sub": (2, 4, 4)}),
    (
        "19 четыре радиальные",
        ClockSpec(hands=tuple(HandSpec(a, 0.6) for a in (0, 90, 180, 270))),
        {"hands": 0, "code": "HANDS_MANY"},
    ),
    ("20 числа 10, 11, 12", ClockSpec(), {"numbers": 4}),
    ("21 крупный почерк", ClockSpec(digit_height_r=0.25, angle_overrides={11: 344.0}), {"numbers": 4}),
    (
        "22 стрелки на 11 и 10",
        ClockSpec(hands=(HandSpec(330, 0.5), HandSpec(300, 0.75))),
        {"hands": 2, "code": "HAND_MINUTE_AT_10"},
    ),
]


@pytest.mark.parametrize(("name", "spec", "expect"), CASES, ids=[c[0] for c in CASES])
def test_tz_15_2_cases(name: str, spec: ClockSpec, expect: dict) -> None:
    res = score(spec)
    if "sub" in expect:
        assert sub(res) == expect["sub"]
    for part in ("contour", "numbers", "hands"):
        if part in expect:
            assert getattr(res, part).score == expect[part], part
    if "total" in expect:
        assert res.total == expect["total"]
    if "code" in expect:
        assert expect["code"] in codes(res)
    assert res.total == sum(sub(res))


def test_case1_only_ok_findings() -> None:
    res = score(ClockSpec())
    assert codes(res) == {"CONTOUR_OK", "NUMBERS_OK", "HANDS_OK"}
    assert res.level == "ok"
    assert res.process.anchoring is False  # 1, 2, 3, 4 — только одно опорное число


def test_case2_missing_params() -> None:
    res = score(ClockSpec(missing=frozenset({4, 9})))
    f = next(f for f in res.findings if f.code == "NUMBERS_MISSING")
    assert f.params == {"numbers": [4, 9]}
    assert f.text == "Не хватает цифр 4 и 9"


def test_case12_center_estimated_from_numbers() -> None:
    res = score(ClockSpec(contour="none", center_offset=(25.0, -15.0)))
    assert sub(res) == (0, 4, 4)
    assert not res.detected.circle.fitted
    assert res.detected.circle.cx == pytest.approx(205, abs=4)
    assert res.detected.circle.cy == pytest.approx(165, abs=4)
    assert res.detected.circle.r == pytest.approx(140, rel=0.05)
    circle = res.detected.circle
    for position in res.detected.expected_positions:
        assert math.hypot(position.x - circle.cx, position.y - circle.cy) == pytest.approx(
            0.82 * circle.r, abs=0.15
        )
    for hand in res.detected.hands:
        assert (hand.x1, hand.y1) == (circle.cx, circle.cy)


def test_four_recognized_numbers_trigger_recentering_even_with_a_repeat() -> None:
    spec = ClockSpec(contour="none", missing=frozenset(range(1, 13)) - {3, 6, 9}, center_offset=(18, -10))
    fallback = score(spec).detected.circle
    assert (fallback.cx, fallback.cy, fallback.r) == (180, 180, 144)
    spec.duplicates = (6,)
    shifted = score(spec).detected.circle
    assert not shifted.fitted
    assert shifted.cx == pytest.approx(198, abs=3)
    assert shifted.cy == pytest.approx(212, abs=3)


@pytest.mark.parametrize("record_timings", [False, True])
def test_empty_drawing(record_timings: bool) -> None:
    data = make_clock(ClockSpec())
    data.strokes.clear()
    if not record_timings:
        data.phases.clear()
    res = score_clock(data, LabelHintRecognizer())
    assert sub(res) == (0, 0, 0)
    assert codes(res) == {"CONTOUR_MISSING", "NUMBERS_MISSING", "HANDS_NONE"}
    assert res.detected.missing == list(range(1, 13))
    assert res.detected.numbers == res.detected.hands == res.detected.unrecognized == []
    assert res.process.stroke_count == res.process.long_pauses == 0
    assert res.process.ink_time_s == res.process.think_time_s == 0
    assert res.process.mean_speed is res.process.think_ratio is None
    assert (
        res.process.latency_contour_s is res.process.latency_numbers_s is res.process.latency_hands_s is None
    )
    assert (res.process.total_time_s is not None) == record_timings


def test_contour_only_without_phase_timings() -> None:
    data = make_clock(ClockSpec())
    data.strokes = [stroke for stroke in data.strokes if stroke.phase == "contour"]
    data.phases.clear()
    res = score_clock(data, LabelHintRecognizer())
    assert sub(res) == (2, 0, 0)
    assert res.detected.circle.fitted is True
    assert res.process.total_time_s is res.process.contour_time_s is res.process.latency_contour_s is None
    assert res.process.ink_time_s > 0
    assert res.process.think_ratio == 0


def test_case17_undone_strokes_counted_in_process() -> None:
    res = score(ClockSpec(undo_strokes=3, clear_hands=True))
    assert sub(res) == (2, 4, 4)
    assert res.process.undo_count == 3
    assert res.process.clear_count == 1
    assert res.process.stroke_count == len(make_clock(ClockSpec(undo_strokes=3, clear_hands=True)).strokes)


def test_case16_duplicate_params() -> None:
    res = score(ClockSpec(duplicates=(12,)))
    duplicate = next(f for f in res.findings if f.code == "NUMBERS_DUPLICATE")
    assert duplicate.params == {"numbers": [12]}


@pytest.mark.parametrize(
    "spec",
    [
        ClockSpec(),
        ClockSpec(missing=frozenset({4, 9})),
        ClockSpec(hands=(HandSpec(335, 0.65), HandSpec(60, 0.65))),
    ],
)
def test_case18_scale_invariance(spec: ClockSpec) -> None:
    base = score(spec)
    for scale in (0.5, 2.0):
        spec.scale = scale
        res = score(spec)
        assert sub(res) == sub(base)
    spec.scale = 1.0


@pytest.mark.parametrize("seed", range(10))
def test_all_cases_stable_under_jitter(seed: int) -> None:
    for _, spec, expect in CASES:
        spec.seed = seed
        res = score(spec)
        if "sub" in expect:
            assert sub(res) == expect["sub"], (seed, spec)
        for part in ("contour", "numbers", "hands"):
            if part in expect:
                assert getattr(res, part).score == expect[part], (seed, part, spec)
        spec.seed = 0


# --- уровень и образование (ТЗ 8.1.8) -----------------------------------------------------------


@pytest.mark.parametrize(
    ("spec", "level"),
    [
        (ClockSpec(), "ok"),
        (ClockSpec(missing=frozenset({4, 9})), "attention"),
        (ClockSpec(missing=frozenset({4, 9}), hands=(HOUR, HandSpec(300.0, 0.75))), "concern"),
    ],
)
def test_levels_by_total(spec: ClockSpec, level: str) -> None:
    assert score(spec, education_years=10).level == level


@pytest.mark.parametrize(
    ("total", "level"),
    [(0, "concern"), (6, "concern"), (7, "attention"), (8, "attention"), (9, "ok"), (10, "ok")],
)
def test_level_boundaries(total: int, level: str) -> None:
    assert level_for(total) == level


@pytest.mark.parametrize(("years", "reads"), [(0, None), (4, True), (10, False)])
def test_low_education_hides_level(years: int, reads: bool | None) -> None:
    res = score(ClockSpec(missing=frozenset({4, 9})), education_years=years, reads_writes=reads)
    assert res.level is None
    assert res.level_text.startswith("При небольшом опыте учёбы")
    assert res.total == 8  # баллы и находки показываются как обычно
    assert "NUMBERS_MISSING" in codes(res)


def test_unknown_education_shows_level_with_note() -> None:
    res = score(ClockSpec())
    assert res.level == "ok"
    assert res.education_note == "Результат зависит от образования"
    assert score(ClockSpec(), reads_writes=True).education_note == res.education_note
    assert score(ClockSpec(), reads_writes=False).education_note is None
    assert score(ClockSpec(), education_years=5).education_note is None


# --- процесс (ТЗ 8.1.5) -------------------------------------------------------------------------


def test_process_metrics_from_timings() -> None:
    data = make_clock(ClockSpec(latency_hands_ms=16_000, order="anchoring"))
    res = score_clock(data, LabelHintRecognizer())
    p = res.process
    assert p.total_time_s == pytest.approx(
        (data.phases[-1].done_at - data.phases[0].shown_at) / 1000, abs=0.01
    )
    assert p.latency_hands_s == pytest.approx(16.0, abs=0.1)
    assert p.anchoring is True
    assert p.digit_order[:4] == [12, 3, 6, 9]
    assert 0 < p.think_ratio < 1
    assert p.mean_speed and p.mean_speed > 0
    assert "PROCESS_LONG_HANDS_LATENCY" in codes(res)
    # Информационные находки на балл не влияют.
    assert sub(res) == (2, 4, 4)


def test_many_corrections_and_pauses_are_informational() -> None:
    res = score(ClockSpec(undo_strokes=4, pause_range_s=(3.5, 4.0)))
    assert {"PROCESS_MANY_CORRECTIONS", "PROCESS_MANY_PAUSES"} <= codes(res)
    assert sub(res) == (2, 4, 4)


# --- ответ и тексты -----------------------------------------------------------------------------


def test_response_shape_matches_tz_8_1_7() -> None:
    res = score(ClockSpec(missing=frozenset({4, 9})))
    body = res.model_dump(mode="json")
    assert set(body) == {
        "total",
        "max",
        "contour",
        "numbers",
        "hands",
        "level",
        "level_text",
        "education_note",
        "findings",
        "process",
        "detected",
        "model_version",
    }
    assert body["max"] == 10
    assert body["contour"] == {"score": 2, "max": 2}
    assert body["numbers"] == {"score": 2, "max": 4}
    assert body["hands"] == {"score": 4, "max": 4}
    assert body["model_version"] == "clock-rules-1.0+label-hint"
    assert set(body["process"]) == {
        "total_time_s",
        "contour_time_s",
        "numbers_time_s",
        "hands_time_s",
        "latency_contour_s",
        "latency_numbers_s",
        "latency_hands_s",
        "ink_time_s",
        "think_time_s",
        "think_ratio",
        "long_pauses",
        "undo_count",
        "clear_count",
        "stroke_count",
        "anchoring",
        "digit_order",
        "mean_speed",
    }
    assert set(body["detected"]) == {
        "circle",
        "numbers",
        "missing",
        "unrecognized",
        "expected_positions",
        "hands",
    }
    assert body["detected"]["missing"] == [4, 9]
    assert len(body["detected"]["expected_positions"]) == 12
    assert set(body["detected"]["expected_positions"][0]) == {"n", "x", "y"}
    assert set(body["detected"]["circle"]) == {"cx", "cy", "r", "coverage", "roundness_err", "fitted"}
    number = body["detected"]["numbers"][0]
    assert set(number) == {"n", "cx", "cy", "bbox", "conf", "angle_err", "status", "decoded_with_context"}
    assert type(number["bbox"]) is list and len(number["bbox"]) == 4
    assert {h["type"] for h in body["detected"]["hands"]} == {"hour", "minute"}
    assert set(body["detected"]["hands"][0]) == {
        "type",
        "x1",
        "y1",
        "x2",
        "y2",
        "angle",
        "target",
        "status",
        "length_r",
    }
    for f in body["findings"]:
        assert set(f) == {"code", "severity", "params", "text"}


def _clock_with_unreadable_seven() -> ClockInput:
    data = make_clock(ClockSpec())
    for stroke in data.strokes:
        if stroke.phase == "numbers" and stroke.label == "7":
            stroke.label = None
    return data


def test_unreadable_number_is_in_overlay() -> None:
    res = score_clock(_clock_with_unreadable_seven(), LabelHintRecognizer())
    assert res.detected.missing == [7]
    assert len(res.detected.unrecognized) == 1
    unreadable = res.detected.unrecognized[0].model_dump(mode="json")
    assert set(unreadable) == {"bbox"} and len(unreadable["bbox"]) == 4
    assert "NUMBERS_UNREADABLE" in codes(res)
    assert "NUMBERS_EXTRA" not in codes(res)


def test_kyrgyz_texts() -> None:
    res = score(ClockSpec(missing=frozenset({4, 9})), lang="ky")
    f = next(f for f in res.findings if f.code == "NUMBERS_MISSING")
    assert f.text == "4 жана 9 сандары жетишпейт"
    assert res.level_text == LEVEL_TEXTS["ky"]["attention"]


def test_findings_i18n_keys_match() -> None:
    assert set(FINDINGS["ru"]) == set(FINDINGS["ky"])
    assert set(LEVEL_TEXTS["ru"]) == set(LEVEL_TEXTS["ky"])


def test_every_emitted_code_has_text_in_both_languages() -> None:
    specs = [spec for _, spec, _ in CASES] + [
        ClockSpec(radius=40),
        ClockSpec(undo_strokes=4, pause_range_s=(3.5, 4.0), latency_hands_ms=16_000),
        ClockSpec(hands_digital=True),
        ClockSpec(radius_overrides={6: 0.25}),
        ClockSpec(hands=(HOUR, MINUTE, HandSpec(180, 0.6))),
        ClockSpec(hands=(HandSpec(270, 0.5), MINUTE)),
        ClockSpec(hands=(HOUR, HandSpec(80, 0.75))),
        ClockSpec(extra_numbers=(("0", 45.0, 0.55),)),
        ClockSpec(pause_range_s=(18, 19)),
    ]
    seen: set[str] = set()
    results = [score(spec) for spec in specs]
    results.append(score_clock(_clock_with_unreadable_seven(), LabelHintRecognizer()))
    for result in results:
        for f in result.findings:
            seen.add(f.code)
            for lang in LANGS:
                assert f.code in FINDINGS[lang], (lang, f.code)
                assert "{" not in render_finding(f.code, f.params, lang)
    assert seen == {code for code in FINDINGS["ru"] if not code.endswith("_one")}


def test_no_forbidden_words_in_texts() -> None:
    forbidden = ("деменц", "альцгеймер", "диагноз", "болезн")
    for lang in LANGS:
        for text in [*FINDINGS[lang].values(), *LEVEL_TEXTS[lang].values()]:
            assert not any(w in text.lower() for w in forbidden), text


def test_format_numbers() -> None:
    assert format_numbers([4], "ru") == "4"
    assert format_numbers([4, 9], "ru") == "4 и 9"
    assert format_numbers([4, 5, 9], "ky") == "4, 5 жана 9"


def test_localized_singular_and_plural_number_findings() -> None:
    assert render_finding("NUMBERS_DUPLICATE", {"numbers": [12]}, "ru") == "Цифра 12 написана несколько раз"
    assert (
        render_finding("NUMBERS_DUPLICATE", {"numbers": [10, 12]}, "ru")
        == "Цифры 10 и 12 написаны несколько раз"
    )
    assert render_finding("NUMBERS_MISSING", {"numbers": [4]}, "ky") == "4 саны жетишпейт"
    assert render_finding("NUMBERS_MISSING", {"numbers": [4, 9]}, "ky") == "4 жана 9 сандары жетишпейт"


@pytest.mark.parametrize("contour", ["circle", "none"])
def test_scoring_is_fast_enough(contour: str) -> None:
    # ТЗ 13: оценка часов ≤ 1.5 с на сервере. Производительность CNN проверяется в задаче 1.6.
    data = make_clock(contour=contour, undo_strokes=4, duplicates=(12, 3), hands_style="tick")
    start = time.perf_counter()
    score_clock(data, LabelHintRecognizer())
    assert time.perf_counter() - start < 1.5


def test_scoring_is_fast_at_input_limits() -> None:
    points_per_stroke = cfg.MAX_POINTS // cfg.MAX_STROKES
    data = ClockInput.model_validate(
        {
            "canvas": {"width": 360, "height": 360},
            "phases": [],
            "strokes": [
                {
                    "phase": "hands",
                    "points": [
                        (180 + i % 2 * 36, 180 + i % 3 * 36, j * points_per_stroke + i, 0.5)
                        for i in range(points_per_stroke)
                    ],
                }
                for j in range(cfg.MAX_STROKES)
            ],
        }
    )
    start = time.perf_counter()
    result = score_clock(data, LabelHintRecognizer())
    assert time.perf_counter() - start < 1.5
    assert result.process.stroke_count == cfg.MAX_STROKES
