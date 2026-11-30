"""Синтетический генератор рисунков часов для тестов и демо-данных (ТЗ 8.1.11).

`make_clock(spec) -> ClockInput`. По умолчанию — идеальные часы: числа на 0.82R, высота цифр 0.14R,
зазор между цифрами двузначного числа 0.03R, часовая стрелка 0.5R на 335°, минутная 0.75R на 60°.
Цифры рисуются из однолинейных шаблонов-полилиний; каждому штриху цифры ставится `_label`
для `LabelHintRecognizer`.
"""

from __future__ import annotations

import itertools
import math
from dataclasses import dataclass, field
from typing import Literal

import numpy as np

from app.services.clock import config as cfg
from app.services.clock.geometry import expected_angle
from app.services.clock.types import ClockInput, PhaseName

# Шаблоны цифр: полилинии в единичном боксе (x ∈ [0, 1] → ширина 0.6h, y ∈ [0, 1] → высота h, y вниз).
_ZERO = [(0.5 + 0.45 * math.sin(a), 0.5 - 0.5 * math.cos(a)) for a in np.linspace(0.0, 2.0 * math.pi, 17)]
DIGIT_TEMPLATES: dict[str, list[list[tuple[float, float]]]] = {
    "0": [_ZERO],
    "1": [[(0.25, 0.25), (0.6, 0.0), (0.6, 1.0)]],
    "2": [[(0.1, 0.25), (0.35, 0.02), (0.7, 0.02), (0.9, 0.25), (0.85, 0.45), (0.1, 1.0), (0.95, 1.0)]],
    "3": [
        [
            (0.1, 0.1),
            (0.5, 0.0),
            (0.85, 0.18),
            (0.8, 0.38),
            (0.45, 0.5),
            (0.85, 0.62),
            (0.9, 0.85),
            (0.5, 1.0),
            (0.1, 0.9),
        ]
    ],
    "4": [[(0.65, 0.0), (0.05, 0.68), (0.95, 0.68)], [(0.72, 0.35), (0.72, 1.0)]],
    "5": [
        [(0.25, 0.0), (0.18, 0.45), (0.6, 0.4), (0.9, 0.62), (0.85, 0.88), (0.5, 1.0), (0.1, 0.9)],
        [(0.25, 0.0), (0.9, 0.0)],
    ],
    "6": [
        [
            (0.8, 0.05),
            (0.45, 0.2),
            (0.15, 0.6),
            (0.3, 0.95),
            (0.7, 0.95),
            (0.85, 0.7),
            (0.6, 0.5),
            (0.3, 0.55),
            (0.15, 0.65),
        ]
    ],
    "7": [[(0.05, 0.0), (0.95, 0.0), (0.4, 1.0)]],
    "8": [
        [
            (0.5, 0.5),
            (0.2, 0.3),
            (0.3, 0.05),
            (0.7, 0.05),
            (0.8, 0.3),
            (0.5, 0.5),
            (0.15, 0.75),
            (0.3, 0.98),
            (0.7, 0.98),
            (0.85, 0.75),
            (0.5, 0.5),
        ]
    ],
    "9": [[(0.85, 0.3), (0.6, 0.02), (0.25, 0.08), (0.15, 0.3), (0.4, 0.5), (0.85, 0.35), (0.8, 1.0)]],
}
DIGIT_WIDTH_RATIO = 0.6  # ширина единичного бокса относительно высоты цифры
POINT_DT_MS = 12  # интервал между точками при рисовании


@dataclass(frozen=True)
class HandSpec:
    angle: float  # градусы по часовой от «12»
    length_r: float  # длина в долях R
    arrowhead: bool = False


DEFAULT_HANDS = (
    HandSpec(angle=cfg.HOUR_TARGET_DEG, length_r=0.5),
    HandSpec(angle=cfg.MINUTE_TARGET_DEG, length_r=0.75),
)


@dataclass
class ClockSpec:
    seed: int = 0
    canvas: float = 360.0  # сторона квадратного холста, логические px
    radius: float = 140.0  # R в px
    scale: float = 1.0  # множитель холста и всех размеров (проверка независимости от масштаба)
    noise_r: float = 0.003  # σ джиттера точек в долях R
    center_offset: tuple[float, float] = (0.0, 0.0)  # смещение центра циферблата от центра холста, px

    # Контур
    contour: Literal["circle", "arc", "ellipse", "none"] = "circle"
    arc_deg: float = 270.0
    ellipse_aspect: float = 0.7

    # Числа
    missing: frozenset[int] = frozenset()
    duplicates: tuple[int, ...] = ()  # повторно нарисованные числа (на 0.6R под оригиналом)
    angle_offsets: dict[int, float] = field(default_factory=dict)  # смещение угла числа, градусы
    radius_overrides: dict[int, float] = field(default_factory=dict)  # радиус числа в долях R
    angle_overrides: dict[int, float] = field(default_factory=dict)  # абсолютный угол числа
    ccw: bool = False  # числа против часовой
    half: Literal["right"] | None = None  # все числа сжаты в правой половине
    digit_height_r: float = 0.14
    digit_gap_r: float = 0.03
    number_ring_r: float = cfg.NUMBERS_RING_R
    order: Literal["sequential", "anchoring"] = "sequential"
    extra_numbers: tuple[tuple[str, float, float], ...] = ()  # (текст, угол, радиус) лишних «чисел»

    # Стрелки
    hands: tuple[HandSpec, ...] = DEFAULT_HANDS
    hands_style: Literal["separate", "tick"] = "separate"
    hands_digital: bool = False  # вместо стрелок написано «11:10» цифрами
    double_trace: bool = False  # каждую стрелку обвели дважды
    hand_start_r: float = 0.03  # стрелка начинается чуть в стороне от центра

    # Исправления и тайминги
    undo_strokes: int = 0  # лишние штрихи на этапе цифр, отменённые через undo
    clear_hands: bool = False  # неверная стрелка, затем «Начать этап заново»
    pause_range_s: tuple[float, float] = (0.5, 3.0)  # паузы между числами
    latency_hands_ms: float = 4000.0


class _Builder:
    def __init__(self, spec: ClockSpec) -> None:
        self.spec = spec
        self.rng = np.random.default_rng(spec.seed)
        self.r = spec.radius * spec.scale
        size = spec.canvas * spec.scale
        if not math.isfinite(self.r) or self.r <= 0 or not 0 < size <= cfg.MAX_CANVAS_SIDE:
            raise ValueError("synthetic clock requires a positive radius and a valid canvas size")
        self.size = size
        self.cx = size / 2.0 + spec.center_offset[0] * spec.scale
        self.cy = size / 2.0 + spec.center_offset[1] * spec.scale
        self.t = 0.0
        self.point_count = 0
        self.strokes: list[dict[str, object]] = []
        self.events: list[dict[str, object]] = []

    # --- примитивы ------------------------------------------------------------------------------
    def polar(self, angle: float, radius_r: float) -> tuple[float, float]:
        a = math.radians(angle)
        return self.cx + radius_r * self.r * math.sin(a), self.cy - radius_r * self.r * math.cos(a)

    def _densify(self, poly: list[tuple[float, float]], step: float) -> np.ndarray:
        if step <= 0:
            raise ValueError("synthetic radius is too small to sample points")
        pts = np.asarray(poly, dtype=float)
        budget = cfg.MAX_POINTS - self.point_count
        if budget == 0:
            raise ValueError("too many points in synthetic clock")
        out = [pts[0]]
        for a, b in itertools.pairwise(pts):
            density = math.dist(a, b) / step
            remaining = budget - len(out)
            if remaining == 0 or not math.isfinite(density) or density > remaining:
                raise ValueError("too many points in synthetic clock")
            n = max(1, math.ceil(density))
            for k in range(1, n + 1):
                out.append(a + (b - a) * k / n)
        return np.asarray(out)

    def stroke(
        self,
        poly: list[tuple[float, float]],
        phase: PhaseName,
        label: str | None = None,
        undone: bool = False,
        step_r: float = 0.015,
        x_bounds: tuple[float, float] | None = None,
    ) -> None:
        if len(self.strokes) >= cfg.MAX_STROKES:
            raise ValueError("too many strokes in synthetic clock")
        pts = self._densify(poly, step_r * self.r)
        pts = pts + self.rng.normal(0.0, self.spec.noise_r * self.r, size=pts.shape)
        if x_bounds is not None:
            # Джиттер не должен закрывать зазор между соседними цифрами.
            pts[:, 0] = np.clip(pts[:, 0], *x_bounds)
        self.point_count += len(pts)
        points = []
        for x, y in pts:
            points.append([float(x), float(y), int(self.t), 0.5])
            self.t += POINT_DT_MS
        stroke: dict[str, object] = {"phase": phase, "undone": undone, "points": points}
        if label is not None:
            stroke["_label"] = label
        self.strokes.append(stroke)

    def pause(self, ms: float) -> None:
        self.t += ms

    # --- цифры ----------------------------------------------------------------------------------
    def digit_width(self, digit: str, h: float) -> tuple[float, float]:
        xs = [x for poly in DIGIT_TEMPLATES[digit] for x, _ in poly]
        return min(xs) * DIGIT_WIDTH_RATIO * h, max(xs) * DIGIT_WIDTH_RATIO * h

    def draw_text(self, text: str, x: float, y: float, phase: PhaseName, h: float) -> None:
        """Число из цифр с центром в (x, y); зазор между цифрами — digit_gap_r * R."""
        gap = self.spec.digit_gap_r * self.r
        spans = [self.digit_width(d, h) for d in text]
        total = sum(hi - lo for lo, hi in spans) + gap * (len(text) - 1)
        left = x - total / 2.0
        for i, (digit, (lo, hi)) in enumerate(zip(text, spans, strict=True)):
            if i:
                self.pause(270)
            ox = left - lo
            oy = y - h / 2.0
            right = left + hi - lo
            for j, poly in enumerate(DIGIT_TEMPLATES[digit]):
                if j:
                    self.pause(120)
                scaled = [(ox + px * DIGIT_WIDTH_RATIO * h, oy + py * h) for px, py in poly]
                self.stroke(scaled, phase, label=digit, step_r=0.012, x_bounds=(left, right))
            left = right + gap

    def number_angle(self, n: int) -> float:
        s = self.spec
        if n in s.angle_overrides:
            return s.angle_overrides[n]
        if s.half == "right":
            angle = 15.0 + (n % 12) * (150.0 / 11.0)
        elif s.ccw:
            angle = -expected_angle(n)
        else:
            angle = expected_angle(n)
        return (angle + s.angle_offsets.get(n, 0.0)) % 360.0

    # --- этапы ----------------------------------------------------------------------------------
    def draw_contour(self) -> None:
        s = self.spec
        if s.contour == "none":
            return
        start = 200.0
        sweep = s.arc_deg if s.contour == "arc" else 360.0
        n = 120
        poly = []
        for k in range(n + 1):
            a = math.radians(start + sweep * k / n)
            ry = s.ellipse_aspect if s.contour == "ellipse" else 1.0
            poly.append((self.cx + self.r * math.sin(a), self.cy - self.r * ry * math.cos(a)))
        self.stroke(poly, "contour", step_r=0.03)

    def draw_numbers(self) -> None:
        s = self.spec
        h = s.digit_height_r * self.r
        numbers = [n for n in range(1, 13) if n not in s.missing]
        if s.order == "anchoring":
            anchors = [n for n in (12, 3, 6, 9) if n in numbers]
            numbers = anchors + [n for n in numbers if n not in anchors]
        positions = [
            (str(n), self.number_angle(n), s.radius_overrides.get(n, s.number_ring_r)) for n in numbers
        ]
        positions.extend((str(n), self.number_angle(n), 0.6) for n in s.duplicates)
        positions.extend(s.extra_numbers)
        for i, (text, angle, radius_r) in enumerate(positions):
            if i:
                gap_ms = float(self.rng.uniform(*s.pause_range_s)) * 1000.0
                # stroke уже сдвинул t на интервал после последней точки.
                self.pause(max(0.0, gap_ms - POINT_DT_MS))
            x, y = self.polar(angle, radius_r)
            self.draw_text(text, x, y, "numbers", h)
        for k in range(s.undo_strokes):
            x, y = self.polar(45.0 + 90.0 * k, 0.45)
            d = 0.06 * self.r
            self.stroke([(x - d, y), (x, y - d), (x + d, y)], "numbers", undone=True)
            self.pause(400)
            self.events.append({"type": "undo", "phase": "numbers", "t": int(self.t)})
            self.pause(600)

    def hand_poly(self, hand: HandSpec) -> list[tuple[float, float]]:
        start = self.polar(hand.angle, self.spec.hand_start_r)
        tip = self.polar(hand.angle, hand.length_r)
        return [start, tip]

    def draw_hands(self) -> None:
        s = self.spec
        if s.clear_hands:
            self.stroke(self.hand_poly(HandSpec(angle=180.0, length_r=0.6)), "hands", undone=True)
            self.pause(500)
            self.events.append({"type": "clear", "phase": "hands", "t": int(self.t)})
            self.pause(800)
        if s.hands_digital:
            h = s.digit_height_r * self.r
            self.draw_text("11", self.cx - 0.2 * self.r, self.cy, "hands", h)
            self.pause(300)
            self.draw_text("10", self.cx + 0.2 * self.r, self.cy, "hands", h)
            return
        traces = 2 if s.double_trace else 1
        tick = s.hands_style == "tick" and len(s.hands) == 2
        if tick:
            first, second = s.hands
            poly = [
                self.polar(first.angle, first.length_r),
                (self.cx, self.cy),
                self.polar(second.angle, second.length_r),
            ]
            for _ in range(traces):
                self.stroke(poly, "hands")
                self.pause(300)
        for hand in s.hands:
            if not tick:
                for _ in range(traces):
                    self.stroke(self.hand_poly(hand), "hands")
                    self.pause(300)
            if hand.arrowhead:
                tip = self.polar(hand.angle, hand.length_r)
                for side in (150.0, -150.0):
                    a = math.radians(hand.angle + side)
                    barb = (tip[0] + 0.1 * self.r * math.sin(a), tip[1] - 0.1 * self.r * math.cos(a))
                    self.stroke([tip, barb], "hands")
                    self.pause(200)
            if not tick or hand.arrowhead:
                self.pause(900)

    def build(self) -> ClockInput:
        phases: list[dict[str, object]] = []
        for name, draw, latency in (
            ("contour", self.draw_contour, 1500.0),
            ("numbers", self.draw_numbers, 1200.0),
            ("hands", self.draw_hands, self.spec.latency_hands_ms),
        ):
            shown = self.t
            self.pause(latency)
            draw()
            self.pause(900)
            phases.append({"name": name, "shown_at": int(shown), "done_at": int(self.t)})
            self.pause(100)
        return ClockInput.model_validate(
            {
                "canvas": {"width": self.size, "height": self.size, "dpr": 3},
                "device": {"pointer_type": "touch", "user_agent": "synthetic"},
                "phases": phases,
                "strokes": self.strokes,
                "events": self.events,
            }
        )


def make_clock(spec: ClockSpec | None = None, **overrides: object) -> ClockInput:
    """Сгенерировать рисунок часов. `make_clock(missing=frozenset({4, 9}))` — то же, что ClockSpec(...)."""
    if spec is None:
        spec = ClockSpec(**overrides)  # type: ignore[arg-type]
    elif overrides:
        raise TypeError("pass either spec or overrides")
    return _Builder(spec).build()
