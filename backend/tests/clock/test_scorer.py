"""Задача 1.5: итоговая оценка — все 22 случая ТЗ 15.2, уровни и образование (8.1.8), процесс, тексты."""

from __future__ import annotations

import pytest

from app.i18n.findings import FINDINGS, LANGS, LEVEL_TEXTS, format_numbers, render_finding
from app.schemas.clock import ClockScoreResponse
from app.services.clock.recognizer import LabelHintRecognizer
from app.services.clock.scorer import score_clock
from app.services.clock.synthetic import ClockSpec, HandSpec, make_clock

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
    scoring = {f.code for f in res.findings if not f.code.startswith("PROCESS_")}
    assert scoring == {"CONTOUR_OK", "NUMBERS_OK", "HANDS_OK"}
    assert res.level == "ok"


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


def test_case17_undone_strokes_counted_in_process() -> None:
    res = score(ClockSpec(undo_strokes=3, clear_hands=True))
    assert sub(res) == (2, 4, 4)
    assert res.process.undo_count == 3
    assert res.process.clear_count == 1
    assert res.process.stroke_count == len(make_clock(ClockSpec(undo_strokes=3, clear_hands=True)).strokes)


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
    body = res.model_dump()
    assert body["max"] == 10
    assert body["contour"] == {"score": 2, "max": 2}
    assert body["model_version"] == "clock-rules-1.0+label-hint"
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
    assert {h["type"] for h in body["detected"]["hands"]} == {"hour", "minute"}
    for f in body["findings"]:
        assert set(f) == {"code", "severity", "params", "text"}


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
        ClockSpec(extra_numbers=(("0", 45.0, 0.55),)),
    ]
    seen: set[str] = set()
    for spec in specs:
        for f in score(spec).findings:
            seen.add(f.code)
            for lang in LANGS:
                assert f.code in FINDINGS[lang], (lang, f.code)
                assert "{" not in render_finding(f.code, f.params, lang)
    assert len(seen) >= 25


def test_no_forbidden_words_in_texts() -> None:
    forbidden = ("деменц", "альцгеймер", "диагноз", "болезн")
    for lang in LANGS:
        for text in [*FINDINGS[lang].values(), *LEVEL_TEXTS[lang].values()]:
            assert not any(w in text.lower() for w in forbidden), text


def test_format_numbers() -> None:
    assert format_numbers([4], "ru") == "4"
    assert format_numbers([4, 9], "ru") == "4 и 9"
    assert format_numbers([4, 5, 9], "ky") == "4, 5 жана 9"


def test_scoring_is_fast_enough() -> None:
    # ТЗ 13: оценка часов ≤ 1.5 с на сервере (здесь — с LabelHint; CNN добавляет батч из ~20 глифов).
    import time

    data = make_clock(ClockSpec(undo_strokes=4, duplicates=(12, 3), hands_style="tick"))
    start = time.perf_counter()
    score_clock(data, LabelHintRecognizer())
    assert time.perf_counter() - start < 1.5
