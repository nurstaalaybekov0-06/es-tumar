"""Геометрия циферблата (ТЗ 8.1.4, «Соглашения о геометрии»).

Экранные координаты: x вправо, y вниз. Угол — градусы по часовой стрелке от «12».
"""

from __future__ import annotations

import math

import numpy as np


def angle_deg(x: float, y: float, cx: float, cy: float) -> float:
    """θ = (degrees(atan2(dx, −dy)) + 360) % 360: верх 0°, право 90°, низ 180°, лево 270°."""
    return (math.degrees(math.atan2(x - cx, -(y - cy))) + 360.0) % 360.0


def angles_deg(pts: np.ndarray, cx: float, cy: float) -> np.ndarray:
    return (np.degrees(np.arctan2(pts[:, 0] - cx, -(pts[:, 1] - cy))) + 360.0) % 360.0


def expected_angle(n: int) -> float:
    """Ожидаемый угол числа n: 12 → 0°, 3 → 90°."""
    return float((n % 12) * 30)


def angle_diff(a: float, b: float) -> float:
    """Разница углов в диапазоне [−180, 180)."""
    return ((a - b + 540.0) % 360.0) - 180.0


def nearest_number(theta: float) -> int:
    """Ближайшее к углу число на циферблате: 0 → 12."""
    n = round(theta / 30.0) % 12
    return 12 if n == 0 else n


def fit_circle_kasa(pts: np.ndarray) -> tuple[float, float, float] | None:
    """Окружность по МНК (алгебраический метод Kasa): [x y 1]·[D E F]ᵀ = −(x² + y²)."""
    if len(pts) < 3:
        return None
    x, y = pts[:, 0], pts[:, 1]
    a = np.column_stack([x, y, np.ones_like(x)])
    b = -(x**2 + y**2)
    try:
        (d, e, f), _, rank, _ = np.linalg.lstsq(a, b, rcond=None)
    except np.linalg.LinAlgError:
        return None
    if rank < 3:  # точки на одной прямой — окружности нет
        return None
    cx, cy = -d / 2.0, -e / 2.0
    r2 = cx**2 + cy**2 - f
    if not np.isfinite(r2) or r2 <= 0:
        return None
    return float(cx), float(cy), float(math.sqrt(r2))


def path_length(pts: np.ndarray) -> float:
    if len(pts) < 2:
        return 0.0
    return float(np.linalg.norm(np.diff(pts, axis=0), axis=1).sum())


def resample(pts: np.ndarray, step: float) -> np.ndarray:
    """Равномерная переразбивка ломаной с шагом step (концы сохраняются)."""
    if len(pts) < 2 or step <= 0:
        return pts.copy()
    seg = np.linalg.norm(np.diff(pts, axis=0), axis=1)
    cum = np.concatenate([[0.0], np.cumsum(seg)])
    total = cum[-1]
    if total == 0:
        return pts[:1].copy()
    n = max(2, math.ceil(total / step) + 1)
    targets = np.linspace(0.0, total, n)
    x = np.interp(targets, cum, pts[:, 0])
    y = np.interp(targets, cum, pts[:, 1])
    return np.column_stack([x, y])


def bbox(pts: np.ndarray) -> tuple[float, float, float, float]:
    """(x_min, y_min, x_max, y_max)."""
    return float(pts[:, 0].min()), float(pts[:, 1].min()), float(pts[:, 0].max()), float(pts[:, 1].max())
