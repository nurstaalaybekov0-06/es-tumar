"""Шаг B: цифры и числа на циферблате (ТЗ 8.1.4).

Штрихи → цифры (глифы) → распознавание CNN → разрез слитных двузначных → контекстное декодирование →
склейка в числа 10/11/12 → проверки положения → балл Rouleau 0–4.
"""

from __future__ import annotations

import itertools
from collections import Counter
from dataclasses import dataclass, field, replace

import numpy as np

from app.services.clock import config as cfg
from app.services.clock.geometry import angle_deg, angle_diff, expected_angle, nearest_number, resample
from app.services.clock.recognizer import DigitRecognizer
from app.services.clock.types import Circle, Finding, Stroke

BBox = tuple[float, float, float, float]
TWO_DIGIT_SECOND = {0: 10, 1: 11, 2: 12}  # «1» + вторая цифра → число


@dataclass
class Glyph:
    strokes: list[Stroke]
    bbox: BBox
    first_t: float
    probs: np.ndarray | None = None
    digit: int | None = None
    conf: float = 0.0
    decoded_with_context: bool = False
    status: str = "ok"  # ok | unrecognized | unreadable
    split_number: int | None = None  # разрезанный слитный глиф сразу даёт 10/11/12

    @property
    def width(self) -> float:
        return self.bbox[2] - self.bbox[0]

    @property
    def height(self) -> float:
        return self.bbox[3] - self.bbox[1]

    @property
    def cx(self) -> float:
        return (self.bbox[0] + self.bbox[2]) / 2.0

    @property
    def cy(self) -> float:
        return (self.bbox[1] + self.bbox[3]) / 2.0


@dataclass
class DetectedNumber:
    n: int
    glyphs: list[Glyph]
    bbox: BBox
    cx: float
    cy: float
    angle: float
    angle_err: float
    r: float  # расстояние до центра в долях R
    conf: float
    decoded_with_context: bool
    first_t: float
    status: str = "ok"  # ok | misplaced


@dataclass
class NumbersResult:
    score: int
    numbers: list[DetectedNumber] = field(default_factory=list)
    missing: list[int] = field(default_factory=list)
    duplicates: list[int] = field(default_factory=list)
    extras_count: int = 0
    invalid: list[BBox] = field(default_factory=list)  # одинокий «0» и прочие недопустимые
    unrecognized: list[BBox] = field(default_factory=list)
    unreadable_count: int = 0
    misplaced_minor: list[int] = field(default_factory=list)
    misplaced_gross: list[int] = field(default_factory=list)
    outside: list[int] = field(default_factory=list)
    center_crowded: list[int] = field(default_factory=list)
    ccw: bool = False
    crowded_half: bool = False
    gross_distortion: bool = False
    findings: list[Finding] = field(default_factory=list)

    @property
    def digit_order(self) -> list[int]:
        return [num.n for num in sorted(self.numbers, key=lambda x: x.first_t)]


# --- глифы --------------------------------------------------------------------------------------


def _bbox_of(strokes: list[Stroke]) -> BBox:
    pts = np.concatenate([s.pts for s in strokes])
    return float(pts[:, 0].min()), float(pts[:, 1].min()), float(pts[:, 0].max()), float(pts[:, 1].max())


def _boxes_touch(a: BBox, b: BBox, pad: float) -> bool:
    return (
        a[0] - pad <= b[2] + pad
        and b[0] - pad <= a[2] + pad
        and a[1] - pad <= b[3] + pad
        and b[1] - pad <= a[3] + pad
    )


def group_glyphs(strokes: list[Stroke], radius: float) -> list[Glyph]:
    """Отсев точек и объединение штрихов в цифры (union-find по пересечению расширенных bbox)."""
    strokes = [s for s in strokes if len(s.pts) >= 1 and s.length >= cfg.DOT_MAX_LEN_R * radius]
    n = len(strokes)
    parent = list(range(n))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    boxes = [_bbox_of([s]) for s in strokes]
    pad = cfg.GLYPH_PAD_R * radius / 2.0  # см. QUESTION-3: 0.02R в сумме, по 0.01R с каждой стороны
    for i in range(n):
        for j in range(i + 1, n):
            if _boxes_touch(boxes[i], boxes[j], pad):
                parent[find(i)] = find(j)
    groups: dict[int, list[Stroke]] = {}
    for i, s in enumerate(strokes):
        groups.setdefault(find(i), []).append(s)
    glyphs = [
        Glyph(strokes=sorted(g, key=lambda s: s.order), bbox=_bbox_of(g), first_t=min(s.start_t for s in g))
        for g in groups.values()
    ]
    glyphs.sort(key=lambda g: g.first_t)
    for g in glyphs:
        if max(g.width, g.height) > cfg.GLYPH_MAX_SIZE_R * radius:
            g.status = "unrecognized"
    return glyphs


def _apply_probs(glyph: Glyph, probs: np.ndarray) -> None:
    glyph.probs = probs
    glyph.digit = int(np.argmax(probs))
    glyph.conf = float(probs[glyph.digit])


def recognize_glyphs(glyphs: list[Glyph], recognizer: DigitRecognizer) -> None:
    """Распознать все кандидаты одним батчем (крупные глифы — не цифры, в CNN не идут)."""
    candidates = [g for g in glyphs if g.status != "unrecognized"]
    if not candidates:
        return
    for glyph, probs in zip(candidates, recognizer.predict([g.strokes for g in candidates]), strict=True):
        _apply_probs(glyph, np.asarray(probs, dtype=float))


# --- слитные двузначные числа -------------------------------------------------------------------


def _cut_strokes(strokes: list[Stroke], cut_x: float) -> tuple[list[Stroke], list[Stroke]]:
    """Разрезать штрихи вертикалью x = cut_x на непрерывные куски слева и справа."""
    left: list[Stroke] = []
    right: list[Stroke] = []
    for s in strokes:
        side = s.pts[:, 0] < cut_x
        start = 0
        for k in range(1, len(s.pts) + 1):
            if k == len(s.pts) or side[k] != side[start]:
                piece = Stroke(
                    pts=s.pts[start:k],
                    t=s.t[start:k],
                    phase=s.phase,
                    undone=s.undone,
                    order=s.order,
                    label=s.label,
                )
                (left if side[start] else right).append(piece)
                start = k
    return left, right


def _split_point(glyph: Glyph, radius: float) -> float | None:
    """Минимум вертикальной проекции в средней части глифа."""
    dense = np.concatenate([resample(s.pts, 0.005 * radius) for s in glyph.strokes])
    x0, _, x1, _ = glyph.bbox
    bins = 24
    hist, edges = np.histogram(dense[:, 0], bins=bins, range=(x0, x1))
    # «1» узкая, поэтому разрез ищем почти по всей ширине (10–90%), а не только в середине.
    lo, hi = bins // 10, bins - bins // 10
    k = lo + int(np.argmin(hist[lo:hi]))
    return float((edges[k] + edges[k + 1]) / 2.0)


def try_split(glyph: Glyph, radius: float, recognizer: DigitRecognizer) -> bool:
    """Глиф шире 1.3 высоты — пробуем разрезать на две цифры, образующие 10, 11 или 12."""
    if (
        glyph.status == "unrecognized"
        or glyph.height <= 0
        or glyph.width / glyph.height <= cfg.SPLIT_MIN_ASPECT
    ):
        return False
    cut = _split_point(glyph, radius)
    if cut is None:
        return False
    left, right = _cut_strokes(glyph.strokes, cut)
    if not left or not right:
        return False
    p_left, p_right = recognizer.predict([left, right])
    d_left, d_right = int(np.argmax(p_left)), int(np.argmax(p_right))
    if p_left[d_left] < cfg.SPLIT_MIN_CONF or p_right[d_right] < cfg.SPLIT_MIN_CONF:
        return False
    if d_left != 1 or d_right not in TWO_DIGIT_SECOND:
        return False
    glyph.split_number = TWO_DIGIT_SECOND[d_right]
    glyph.digit = None
    glyph.conf = float(min(p_left[d_left], p_right[d_right]))
    glyph.status = "ok"
    return True


# --- контекстное декодирование ------------------------------------------------------------------


def _digits_of(n: int) -> list[int]:
    return sorted({int(c) for c in str(n)})


def decode_with_context(glyph: Glyph, circle: Circle) -> None:
    """Уверенность < 0.6 — берём цифры ближайшего по углу числа, если CNN даёт им ≥ 0.2 (ТЗ 8.1.4, п. 5)."""
    if glyph.status != "ok" or glyph.split_number is not None or glyph.probs is None:
        return
    if glyph.conf >= cfg.CONTEXT_MAX_CONF:
        return  # уверенное распознавание: положение не учитываем, чтобы не скрыть ошибку человека
    n_pos = nearest_number(angle_deg(glyph.cx, glyph.cy, circle.cx, circle.cy))
    candidates = [d for d in _digits_of(n_pos) if glyph.probs[d] >= cfg.CONTEXT_MIN_PROB]
    if candidates:
        best = max(candidates, key=lambda d: glyph.probs[d])  # type: ignore[index]
        glyph.digit = best
        glyph.conf = float(glyph.probs[best])
        glyph.decoded_with_context = True
        return
    if glyph.conf < cfg.UNREADABLE_CONF:
        glyph.status = "unreadable"


# --- склейка в числа ----------------------------------------------------------------------------


def _can_merge(first: Glyph, second: Glyph, max_gap_h: float) -> bool:
    if second.digit not in TWO_DIGIT_SECOND or second.cx <= first.cx:
        return False
    h = max(first.height, second.height)
    if h <= 0:
        return False
    gap = second.bbox[0] - first.bbox[2]
    return gap < max_gap_h * h and abs(second.cy - first.cy) < cfg.MERGE_MAX_DY_H * h


def _merged_bbox(glyphs: list[Glyph]) -> BBox:
    return (
        min(g.bbox[0] for g in glyphs),
        min(g.bbox[1] for g in glyphs),
        max(g.bbox[2] for g in glyphs),
        max(g.bbox[3] for g in glyphs),
    )


def assemble_numbers(glyphs: list[Glyph]) -> tuple[list[tuple[int, list[Glyph]]], list[Glyph]]:
    """Числа из распознанных глифов. Возвращает (числа, недопустимые глифы: одинокий «0»)."""
    usable = [g for g in glyphs if g.status == "ok"]
    used: set[int] = set()
    numbers: list[tuple[int, list[Glyph]]] = []

    for i, g in enumerate(usable):  # жадно по времени: «1» + следующий глиф
        if i in used:
            continue
        if g.split_number is not None:
            numbers.append((g.split_number, [g]))
            used.add(i)
            continue
        if g.digit == 1:
            j = next((k for k in range(i + 1, len(usable)) if k not in used), None)
            if (
                j is not None
                and usable[j].split_number is None
                and _can_merge(g, usable[j], cfg.MERGE_MAX_GAP_H)
            ):
                numbers.append((TWO_DIGIT_SECOND[usable[j].digit or 0], [g, usable[j]]))
                used.update({i, j})

    for i, g in enumerate(usable):  # запасной вариант: не подряд по времени, но почти вплотную
        if i in used or g.digit != 1 or g.split_number is not None:
            continue
        options = [
            k
            for k, other in enumerate(usable)
            if k not in used and k != i and other.split_number is None
            and _can_merge(g, other, cfg.MERGE_FALLBACK_GAP_H)
        ]  # fmt: skip
        if options:
            k = min(options, key=lambda k: usable[k].bbox[0] - g.bbox[2])
            numbers.append((TWO_DIGIT_SECOND[usable[k].digit or 0], [g, usable[k]]))
            used.update({i, k})

    invalid: list[Glyph] = []
    for i, g in enumerate(usable):
        if i in used:
            continue
        if g.digit is not None and 1 <= g.digit <= 9:
            numbers.append((g.digit, [g]))
        else:
            invalid.append(g)
    return numbers, invalid


# --- проверки и балл ----------------------------------------------------------------------------


def _detected(n: int, glyphs: list[Glyph], circle: Circle) -> DetectedNumber:
    box = _merged_bbox(glyphs)
    cx, cy = (box[0] + box[2]) / 2.0, (box[1] + box[3]) / 2.0
    theta = angle_deg(cx, cy, circle.cx, circle.cy)
    return DetectedNumber(
        n=n,
        glyphs=glyphs,
        bbox=box,
        cx=cx,
        cy=cy,
        angle=theta,
        angle_err=angle_diff(theta, expected_angle(n)),
        r=float(np.hypot(cx - circle.cx, cy - circle.cy) / circle.r),
        conf=min(g.conf for g in glyphs),
        decoded_with_context=any(g.decoded_with_context for g in glyphs),
        first_t=min(g.first_t for g in glyphs),
    )


def _is_ccw(best: dict[int, DetectedNumber]) -> bool:
    pairs = [(n, n + 1) for n in range(1, 12)] + [(12, 1)]
    deltas = [angle_diff(best[b].angle, best[a].angle) for a, b in pairs if a in best and b in best]
    if len(deltas) < cfg.CCW_MIN_PAIRS:
        return False
    return sum(1 for d in deltas if d < 0) / len(deltas) > cfg.CCW_MIN_SHARE


def _is_crowded(best: dict[int, DetectedNumber]) -> bool:
    if len(best) < cfg.CROWDED_MIN_NUMBERS:
        return False
    angles = sorted(num.angle for num in best.values())
    gaps = [b - a for a, b in itertools.pairwise(angles)] + [angles[0] + 360.0 - angles[-1]]
    return max(gaps) >= cfg.CROWDED_GAP_DEG


def evaluate_numbers(glyphs: list[Glyph], circle: Circle) -> NumbersResult:
    """Проверки и балл по уже распознанным глифам при заданных центре и радиусе (глифы не меняются)."""
    glyphs = [replace(g) for g in glyphs]
    for g in glyphs:
        decode_with_context(g, circle)
    raw_numbers, invalid = assemble_numbers(glyphs)
    numbers = [_detected(n, gs, circle) for n, gs in raw_numbers]
    numbers.sort(key=lambda num: num.first_t)

    counts = Counter(num.n for num in numbers)
    found = set(counts)
    res = NumbersResult(score=0, numbers=numbers)
    res.missing = sorted(set(range(1, 13)) - found)
    res.duplicates = sorted(n for n, c in counts.items() if c > 1)
    res.invalid = [g.bbox for g in invalid]
    res.unrecognized = [g.bbox for g in glyphs if g.status == "unrecognized"]
    res.unreadable_count = sum(1 for g in glyphs if g.status == "unreadable")
    res.extras_count = len(res.invalid) + len(res.unrecognized)

    minor: set[int] = set()
    gross: set[int] = set()
    for num in numbers:
        err = abs(num.angle_err)
        if err > cfg.MISPLACED_GROSS_DEG:
            gross.add(num.n)
        elif err > cfg.MISPLACED_MINOR_DEG:
            minor.add(num.n)
        if num.r > cfg.OUTSIDE_R:
            res.outside.append(num.n)
        elif num.r < cfg.CENTER_CROWDED_R:
            res.center_crowded.append(num.n)
        if (num.r > cfg.OUTSIDE_R or num.r < cfg.CENTER_CROWDED_R) and err <= cfg.MISPLACED_MINOR_DEG:
            minor.add(num.n)  # верно по углу, но вне кольца — тоже смещение
        if num.n in gross or num.n in minor:
            num.status = "misplaced"
    res.misplaced_gross = sorted(gross)
    res.misplaced_minor = sorted(minor - gross)
    res.outside = sorted(set(res.outside))
    res.center_crowded = sorted(set(res.center_crowded))

    best: dict[int, DetectedNumber] = {}
    for num in numbers:  # для порядка и сжатия берём экземпляр числа, лучше всего стоящий по углу
        if num.n not in best or abs(num.angle_err) < abs(best[num.n].angle_err):
            best[num.n] = num
    res.ccw = _is_ccw(best)
    res.crowded_half = _is_crowded(best)
    res.gross_distortion = (
        len(res.misplaced_gross) >= cfg.GROSS_MISPLACED_COUNT
        or len(res.outside) >= cfg.GROSS_OUTSIDE_COUNT
        or res.crowded_half
    )

    has_errors = bool(res.missing or res.extras_count or res.duplicates)
    if len(found) < cfg.NUMBERS_MIN_VALID:
        res.score = 0
    elif has_errors and (res.gross_distortion or res.ccw):
        res.score = 1
    elif has_errors or res.ccw or res.gross_distortion:
        res.score = 2
    elif not res.misplaced_gross and len(res.misplaced_minor) <= 1:
        res.score = 4
    else:
        res.score = 3
    res.findings = _findings(res)
    return res


def _findings(res: NumbersResult) -> list[Finding]:
    out: list[Finding] = []
    if res.score == 4:
        out.append(Finding("NUMBERS_OK", "ok"))
    if res.missing:
        out.append(Finding("NUMBERS_MISSING", "major", {"numbers": res.missing}))
    if res.extras_count:
        out.append(Finding("NUMBERS_EXTRA", "minor", {"count": res.extras_count}))
    if res.duplicates:
        out.append(Finding("NUMBERS_DUPLICATE", "minor", {"numbers": res.duplicates}))
    if res.unreadable_count:
        out.append(Finding("NUMBERS_UNREADABLE", "info", {"count": res.unreadable_count}))
    if res.ccw:
        out.append(Finding("NUMBERS_CCW", "major"))
    if res.crowded_half:
        out.append(Finding("NUMBERS_CROWDED", "major"))
    misplaced = sorted(set(res.misplaced_minor) | set(res.misplaced_gross))
    if misplaced and not res.ccw and not res.crowded_half:  # там смещение объясняет общая находка
        out.append(
            Finding("NUMBERS_MISPLACED", "major" if res.misplaced_gross else "minor", {"numbers": misplaced})
        )
    if res.outside:
        out.append(
            Finding("NUMBERS_OUTSIDE", "major" if res.gross_distortion else "minor", {"numbers": res.outside})
        )
    if res.center_crowded:
        out.append(Finding("NUMBERS_CENTER_CROWDED", "minor", {"numbers": res.center_crowded}))
    return out


def score_numbers(
    strokes: list[Stroke], circle: Circle, recognizer: DigitRecognizer
) -> tuple[NumbersResult, list[Glyph]]:
    """Полный шаг B для штрихов этапа `numbers`. Глифы возвращаются для повторной оценки с другим центром."""
    glyphs = group_glyphs(strokes, circle.r)
    recognize_glyphs(glyphs, recognizer)
    for g in glyphs:
        try_split(g, circle.r, recognizer)
    return evaluate_numbers(glyphs, circle), glyphs
