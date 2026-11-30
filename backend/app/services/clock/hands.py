"""Шаг C: стрелки (ТЗ 8.1.4).

Штрихи этапа `hands` → ресэмплинг → разрезание по излому и у центра → радиальные сегменты → слияние
дублей → количество стрелок → назначение «часовая / минутная» → ошибки и балл Rouleau 0–4.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field, replace

import numpy as np

from app.services.clock import config as cfg
from app.services.clock.geometry import angle_deg, angle_diff, nearest_number, path_length, resample
from app.services.clock.numbers import group_glyphs, recognize_glyphs
from app.services.clock.recognizer import DigitRecognizer
from app.services.clock.types import Circle, Finding, Stroke, active


@dataclass
class Hand:
    angle: float  # угол дальнего конца относительно центра
    length_r: float  # расстояние от центра до дальнего конца, в долях R
    tip: tuple[float, float]
    role: str = "extra"  # hour | minute | extra
    target: float | None = None
    error: float | None = None
    status: str = "ok"  # ok | minor | gross


@dataclass
class HandsResult:
    score: int
    hands: list[Hand] = field(default_factory=list)  # назначенные и лишние стрелки
    digital_digits: int = 0
    findings: list[Finding] = field(default_factory=list)


# --- сегменты -----------------------------------------------------------------------------------


def _points_at(pts: np.ndarray, distances: np.ndarray, offsets: np.ndarray) -> np.ndarray:
    return np.column_stack([np.interp(offsets, distances, axis) for axis in pts.T])


def _kink_offsets(pts: np.ndarray, distances: np.ndarray, step: float) -> np.ndarray:
    """Ищем вершины на исходной ломаной, измеряя поворот на масштабе ресэмплинга."""
    if len(pts) < 3:
        return np.empty(0)
    offsets = distances[1:-1]
    window = cfg.HAND_KINK_WINDOW_STEPS * step
    incoming = pts[1:-1] - _points_at(pts, distances, offsets - window)
    outgoing = _points_at(pts, distances, offsets + window) - pts[1:-1]
    cross = incoming[:, 0] * outgoing[:, 1] - incoming[:, 1] * outgoing[:, 0]
    dot = np.sum(incoming * outgoing, axis=1)
    turns = np.arctan2(np.abs(cross), dot)
    candidates = np.flatnonzero(turns > math.radians(cfg.HAND_KINK_DEG))
    if not len(candidates):
        return np.empty(0)
    # Соседние точки сильного поворота могут относиться к одной вершине.
    gaps = (np.diff(candidates) > 1) | (np.diff(offsets[candidates]) > window)
    regions = np.split(candidates, np.flatnonzero(gaps) + 1)
    return np.array([offsets[region[np.argmax(turns[region])]] for region in regions])


def _center_offset(pts: np.ndarray, distances: np.ndarray, circle: Circle) -> float | None:
    """Проекция центра на ближайший отрезок целого штриха, включая точки между отсчётами."""
    center = np.array([circle.cx, circle.cy])
    if min(math.dist(pts[0], center), math.dist(pts[-1], center)) <= cfg.HAND_CENTER_SPLIT_ENDS_R * circle.r:
        return None
    toward_center = center - pts[:-1]
    edges = np.diff(pts, axis=0)
    lengths = np.hypot(*edges.T)
    directions = np.divide(edges, lengths[:, None], out=np.zeros_like(edges), where=lengths[:, None] != 0)
    projections = np.sum(toward_center * directions, axis=1).clip(0, lengths)
    dx, dy = (toward_center - directions * projections[:, None]).T
    gaps = np.hypot(dx, dy)
    closest = int(np.argmin(gaps))
    if gaps[closest] < cfg.HAND_CENTER_SPLIT_NEAR_R * circle.r:
        return float(distances[closest] + projections[closest])
    return None


def _split_stroke(pts: np.ndarray, step: float, circle: Circle) -> list[np.ndarray]:
    dx, dy = np.diff(pts, axis=0).T
    distances = np.concatenate(([0.0], np.cumsum(np.hypot(dx, dy))))
    total = float(distances[-1])
    if total == 0 or total < cfg.HAND_MIN_LEN_R * circle.r:
        return []

    samples = resample(pts, step)
    cuts = _kink_offsets(pts, distances, step)
    if (center := _center_offset(pts, distances, circle)) is not None:
        cuts = np.append(cuts, center)
    if not len(cuts):
        return [samples]

    # Вставляем точные границы в сетку, не увеличивая бюджет ресэмплинга на каждый отрезок.
    limits = np.unique(np.concatenate(([0.0], cuts, [total])))
    endpoints = _points_at(pts, distances, limits)
    offsets = np.linspace(0.0, total, len(samples)) if step > 0 else distances
    starts = np.searchsorted(offsets, limits[:-1], side="right")
    ends = np.searchsorted(offsets, limits[1:], side="left")
    return [
        np.vstack((left, samples[start:end], right))
        for left, start, end, right in zip(endpoints[:-1], starts, ends, endpoints[1:], strict=True)
    ]


def segments(strokes: list[Stroke], circle: Circle) -> list[np.ndarray]:
    step = cfg.HAND_RESAMPLE_STEP_R * circle.r
    return [piece for stroke in strokes for piece in _split_stroke(stroke.pts, step, circle)]


def radial_hand(seg: np.ndarray, circle: Circle) -> Hand | None:
    """Радиальный сегмент: один конец у центра (< 0.3R), длина ≥ 0.25R, прямизна ≥ 0.8."""
    d0 = math.hypot(seg[0, 0] - circle.cx, seg[0, 1] - circle.cy)
    d1 = math.hypot(seg[-1, 0] - circle.cx, seg[-1, 1] - circle.cy)
    if min(d0, d1) >= cfg.RADIAL_NEAR_CENTER_R * circle.r:
        return None
    path = path_length(seg)
    if path < cfg.RADIAL_MIN_LEN_R * circle.r or path == 0:
        return None
    if math.dist(seg[0], seg[-1]) / path < cfg.RADIAL_MIN_STRAIGHTNESS:
        return None
    far = seg[-1] if d0 <= d1 else seg[0]
    return Hand(
        angle=angle_deg(float(far[0]), float(far[1]), circle.cx, circle.cy),
        length_r=max(d0, d1) / circle.r,
        tip=(float(far[0]), float(far[1])),
    )


def merge_duplicates(hands: list[Hand]) -> list[Hand]:
    """Стрелку обвели дважды: радиальные сегменты ближе 12° сливаются, длина — максимальная."""
    merged: list[Hand] = []
    for hand in sorted(hands, key=lambda h: -h.length_r):
        if any(abs(angle_diff(hand.angle, m.angle)) < cfg.HAND_MERGE_DEG for m in merged):
            continue
        merged.append(hand)
    return merged


# --- назначение и ошибки ------------------------------------------------------------------------


def _status(err: float) -> str:
    if abs(err) <= cfg.HAND_OK_DEG:
        return "ok"
    if abs(err) <= cfg.HAND_MINOR_DEG:
        return "minor"
    return "gross"


def _assignment_cost(hour: Hand, minute: Hand) -> float:
    cost = abs(angle_diff(hour.angle, cfg.HOUR_TARGET_DEG)) + abs(
        angle_diff(minute.angle, cfg.MINUTE_TARGET_DEG)
    )
    if minute.length_r < hour.length_r:
        cost += cfg.HAND_LENGTH_PENALTY  # разрешает ничьи: длинная стрелка — минутная
    return cost


def assign(hands: list[Hand]) -> tuple[Hand, Hand, list[Hand]]:
    """Лучшая пара «часовая / минутная» среди найденных стрелок; остальные — лишние."""
    best: tuple[float, int, int] | None = None
    for i, h in enumerate(hands):
        for j, m in enumerate(hands):
            if i == j:
                continue
            cost = _assignment_cost(h, m)
            if best is None or cost < best[0]:
                best = (cost, i, j)
    if best is None:
        raise ValueError("assign() needs at least two hands")
    _, i, j = best
    hour_error = angle_diff(hands[i].angle, cfg.HOUR_TARGET_DEG)
    minute_error = angle_diff(hands[j].angle, cfg.MINUTE_TARGET_DEG)
    hour = replace(
        hands[i], role="hour", target=cfg.HOUR_TARGET_DEG, error=hour_error, status=_status(hour_error)
    )
    minute = replace(
        hands[j],
        role="minute",
        target=cfg.MINUTE_TARGET_DEG,
        error=minute_error,
        status=_status(minute_error),
    )
    extras = [h for k, h in enumerate(hands) if k not in (i, j)]
    return hour, minute, extras


def _count_digits(strokes: list[Stroke], circle: Circle, recognizer: DigitRecognizer) -> int:
    glyphs = group_glyphs(strokes, circle.r)
    recognize_glyphs(glyphs, recognizer)
    return sum(1 for g in glyphs if g.status == "ok" and g.conf >= cfg.UNREADABLE_CONF)


def score_hands(strokes: list[Stroke], circle: Circle, recognizer: DigitRecognizer) -> HandsResult:
    strokes = active(strokes, "hands")
    found = [h for seg in segments(strokes, circle) if (h := radial_hand(seg, circle)) is not None]
    hands = merge_duplicates(found)

    if not hands:
        digits = _count_digits(strokes, circle, recognizer) if strokes else 0
        if digits >= cfg.HANDS_DIGITAL_MIN_DIGITS:
            return HandsResult(score=1, digital_digits=digits, findings=[Finding("HANDS_DIGITAL", "major")])
        return HandsResult(score=0, digital_digits=digits, findings=[Finding("HANDS_NONE", "major")])
    if len(hands) >= cfg.HANDS_MANY_MIN_COUNT:
        return HandsResult(score=0, hands=hands, findings=[Finding("HANDS_MANY", "major")])
    if len(hands) == 1:
        return HandsResult(score=1, hands=hands, findings=[Finding("HANDS_ONE", "major")])

    hour, minute, extras = assign(hands)
    findings: list[Finding] = []
    minute_at_10 = abs(angle_diff(minute.angle, cfg.MINUTE_AT_10_DEG)) <= cfg.MINUTE_AT_10_TOL_DEG
    size_ok = hour.length_r > 0 and minute.length_r / hour.length_r >= cfg.HAND_SIZE_RATIO

    if hour.status != "ok":
        findings.append(
            Finding(
                "HAND_HOUR_WRONG",
                "major" if hour.status == "gross" else "minor",
                {"points_to": nearest_number(hour.angle)},
            )
        )
    if minute_at_10:
        findings.append(Finding("HAND_MINUTE_AT_10", "major"))
    elif minute.status != "ok":
        findings.append(
            Finding(
                "HAND_MINUTE_WRONG",
                "major" if minute.status == "gross" else "minor",
                {"points_to": nearest_number(minute.angle)},
            )
        )
    if not size_ok:
        findings.append(Finding("HANDS_SIZE_EQUAL", "minor"))

    if "gross" in (hour.status, minute.status) or minute_at_10:
        score = 2
    elif hour.status == "ok" and minute.status == "ok":
        score = 4 if size_ok else 3
    else:
        score = 3  # обе в пределах лёгкой ошибки, хотя бы одна не OK
    if extras:
        findings.append(Finding("HANDS_EXTRA", "minor"))
        score = min(score, 2)
    if score == 4:
        findings.insert(0, Finding("HANDS_OK", "ok"))
    return HandsResult(score=score, hands=[hour, minute, *extras], findings=findings)
