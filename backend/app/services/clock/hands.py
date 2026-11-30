"""Шаг C: стрелки (ТЗ 8.1.4).

Штрихи этапа `hands` → ресэмплинг → разрезание по излому и у центра → радиальные сегменты → слияние
дублей → количество стрелок → назначение «часовая / минутная» → ошибки и балл Rouleau 0–4.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

from app.services.clock import config as cfg
from app.services.clock.geometry import angle_deg, angle_diff, nearest_number, resample
from app.services.clock.numbers import group_glyphs, recognize_glyphs
from app.services.clock.recognizer import DigitRecognizer
from app.services.clock.types import Circle, Finding, Stroke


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


def _turn_angles(pts: np.ndarray) -> np.ndarray:
    """Угол поворота (градусы) в каждой внутренней точке, по направлениям через одну точку."""
    if len(pts) < 5:
        return np.zeros(len(pts))
    out = np.zeros(len(pts))
    for i in range(2, len(pts) - 2):
        a = pts[i] - pts[i - 2]
        b = pts[i + 2] - pts[i]
        na, nb = np.linalg.norm(a), np.linalg.norm(b)
        if na == 0 or nb == 0:
            continue
        cos = float(np.clip(np.dot(a, b) / (na * nb), -1.0, 1.0))
        out[i] = math.degrees(math.acos(cos))
    return out


def _split_at_kinks(pts: np.ndarray) -> list[np.ndarray]:
    turns = _turn_angles(pts)
    pieces: list[np.ndarray] = []
    start = 0
    i = 2
    while i < len(pts) - 2:
        if turns[i] > cfg.HAND_KINK_DEG:
            # вершина излома — точка с максимальным поворотом в окрестности
            j = i + int(np.argmax(turns[i : min(i + 3, len(pts) - 2)]))
            pieces.append(pts[start : j + 1])
            start = j
            i = j + 3
            continue
        i += 1
    pieces.append(pts[start:])
    return [p for p in pieces if len(p) >= 2]


def _split_at_center(pts: np.ndarray, circle: Circle) -> list[np.ndarray]:
    """«Галочка» одним штрихом: проходит у центра, оба конца далеко → режем в ближайшей к центру точке."""
    dist = np.hypot(pts[:, 0] - circle.cx, pts[:, 1] - circle.cy)
    k = int(np.argmin(dist))
    near = dist[k] < cfg.HAND_CENTER_SPLIT_NEAR_R * circle.r
    ends_far = min(dist[0], dist[-1]) > cfg.HAND_CENTER_SPLIT_ENDS_R * circle.r
    if near and ends_far and 0 < k < len(pts) - 1:
        return [pts[: k + 1], pts[k:]]
    return [pts]


def segments(strokes: list[Stroke], circle: Circle) -> list[np.ndarray]:
    step = cfg.HAND_RESAMPLE_STEP_R * circle.r
    out: list[np.ndarray] = []
    for s in strokes:
        if s.length < cfg.HAND_MIN_LEN_R * circle.r:
            continue
        pts = resample(s.pts, step)
        for piece in _split_at_kinks(pts):
            out.extend(_split_at_center(piece, circle))
    return out


def radial_hand(seg: np.ndarray, circle: Circle) -> Hand | None:
    """Радиальный сегмент: один конец у центра (< 0.3R), длина ≥ 0.25R, прямизна ≥ 0.8."""
    d0 = math.hypot(seg[0, 0] - circle.cx, seg[0, 1] - circle.cy)
    d1 = math.hypot(seg[-1, 0] - circle.cx, seg[-1, 1] - circle.cy)
    near, far = (seg[0], seg[-1]) if d0 <= d1 else (seg[-1], seg[0])
    if min(d0, d1) >= cfg.RADIAL_NEAR_CENTER_R * circle.r:
        return None
    path = float(np.linalg.norm(np.diff(seg, axis=0), axis=1).sum())
    chord = float(np.linalg.norm(far - near))
    if path < cfg.RADIAL_MIN_LEN_R * circle.r or path == 0 or chord / path < cfg.RADIAL_MIN_STRAIGHTNESS:
        return None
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
    hour, minute = hands[i], hands[j]
    hour.role, hour.target = "hour", cfg.HOUR_TARGET_DEG
    minute.role, minute.target = "minute", cfg.MINUTE_TARGET_DEG
    hour.error = angle_diff(hour.angle, cfg.HOUR_TARGET_DEG)
    minute.error = angle_diff(minute.angle, cfg.MINUTE_TARGET_DEG)
    hour.status, minute.status = _status(hour.error), _status(minute.error)
    extras = [h for k, h in enumerate(hands) if k not in (i, j)]
    return hour, minute, extras


def _count_digits(strokes: list[Stroke], circle: Circle, recognizer: DigitRecognizer) -> int:
    glyphs = group_glyphs(strokes, circle.r)
    recognize_glyphs(glyphs, recognizer)
    return sum(1 for g in glyphs if g.status == "ok" and g.conf >= cfg.CONTEXT_MAX_CONF)


def score_hands(strokes: list[Stroke], circle: Circle, recognizer: DigitRecognizer) -> HandsResult:
    found = [h for seg in segments(strokes, circle) if (h := radial_hand(seg, circle)) is not None]
    hands = merge_duplicates(found)

    if not hands:
        digits = _count_digits(strokes, circle, recognizer) if strokes else 0
        if digits >= cfg.HANDS_DIGITAL_MIN_DIGITS:
            return HandsResult(score=1, digital_digits=digits, findings=[Finding("HANDS_DIGITAL", "major")])
        return HandsResult(score=0, digital_digits=digits, findings=[Finding("HANDS_NONE", "major")])
    if len(hands) >= 4:
        return HandsResult(score=0, hands=hands, findings=[Finding("HANDS_MANY", "major")])
    if len(hands) == 1:
        return HandsResult(score=1, hands=hands, findings=[Finding("HANDS_ONE", "major")])

    hour, minute, extras = assign(hands)
    findings: list[Finding] = []
    minute_at_10 = abs(angle_diff(minute.angle, cfg.MINUTE_AT_10_DEG)) <= cfg.MINUTE_AT_10_TOL_DEG
    size_ok = hour.length_r > 0 and minute.length_r / hour.length_r >= cfg.HAND_SIZE_RATIO

    if hour.status != "ok":
        findings.append(
            Finding("HAND_HOUR_WRONG", "major" if hour.status == "gross" else "minor",
                    {"points_to": nearest_number(hour.angle)})
        )  # fmt: skip
    if minute_at_10:
        findings.append(Finding("HAND_MINUTE_AT_10", "major"))
    elif minute.status != "ok":
        findings.append(
            Finding("HAND_MINUTE_WRONG", "major" if minute.status == "gross" else "minor",
                    {"points_to": nearest_number(minute.angle)})
        )  # fmt: skip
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
