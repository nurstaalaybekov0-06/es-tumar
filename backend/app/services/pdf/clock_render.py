"""Рисунок часов для PDF из штрихов (ТЗ 8.11): Pillow, лёгкое наложение — найденный круг и пропущенные цифры.

Чистая функция: на входе `raw` (формат 8.1.3) и `detected` из оценки, на выходе PNG.
Отменённые штрихи (`undone`) не рисуются — врач видит итоговый рисунок, как его видел человек.
"""

from __future__ import annotations

from io import BytesIO

from PIL import Image, ImageDraw

from app.services.report import config

INK = (17, 17, 17)
CIRCLE = (31, 95, 139)
MISSING = (192, 57, 43)
DASHES = 48  # штрихов в пунктирном круге


def _transform(raw: dict) -> tuple[float, float, float]:
    canvas = raw.get("canvas") or {}
    width = float(canvas.get("width") or 360)
    height = float(canvas.get("height") or 360)
    side = config.CLOCK_IMAGE_SIDE - 2 * config.CLOCK_IMAGE_PADDING
    scale = side / max(width, height)
    off_x = config.CLOCK_IMAGE_PADDING + (side - width * scale) / 2
    off_y = config.CLOCK_IMAGE_PADDING + (side - height * scale) / 2
    return scale, off_x, off_y


def render_clock(raw: dict, detected: dict) -> bytes:
    scale, off_x, off_y = _transform(raw)

    def point(x: float, y: float) -> tuple[float, float]:
        return off_x + x * scale, off_y + y * scale

    image = Image.new("RGB", (config.CLOCK_IMAGE_SIDE, config.CLOCK_IMAGE_SIDE), "white")
    draw = ImageDraw.Draw(image)

    circle = detected.get("circle") or {}
    if circle.get("fitted") and circle.get("r"):
        cx, cy = point(float(circle["cx"]), float(circle["cy"]))
        r = float(circle["r"]) * scale
        for i in range(0, DASHES, 2):
            draw.arc(
                (cx - r, cy - r, cx + r, cy + r),
                start=360 * i / DASHES,
                end=360 * (i + 1) / DASHES,
                fill=CIRCLE,
                width=config.CLOCK_OVERLAY_WIDTH,
            )

    width = config.CLOCK_STROKE_WIDTH
    for stroke in raw.get("strokes") or []:
        if stroke.get("undone"):
            continue
        points = [point(float(p[0]), float(p[1])) for p in stroke.get("points") or [] if len(p) >= 2]
        if len(points) == 1:
            x, y = points[0]
            draw.ellipse((x - width / 2, y - width / 2, x + width / 2, y + width / 2), fill=INK)
        elif points:
            draw.line(points, fill=INK, width=width, joint="curve")

    expected = {int(p["n"]): (float(p["x"]), float(p["y"])) for p in detected.get("expected_positions") or []}
    mark = max(6.0, 0.09 * float(circle.get("r") or 0) * scale)
    for n in detected.get("missing") or []:
        if n in expected:
            x, y = point(*expected[n])
            draw.ellipse(
                (x - mark, y - mark, x + mark, y + mark), outline=MISSING, width=config.CLOCK_OVERLAY_WIDTH
            )

    out = BytesIO()
    image.save(out, format="PNG", optimize=True)
    return out.getvalue()


def thumbnail_ok(raw: dict) -> bool:
    """Есть ли что рисовать (пустой рисунок — только рамка)."""
    return any(not s.get("undone") and s.get("points") for s in raw.get("strokes") or [])
