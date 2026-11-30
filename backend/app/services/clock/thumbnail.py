"""Небольшое изображение готового рисунка часов для кабинета семьи (ТЗ 6.1)."""

from __future__ import annotations

from base64 import b64encode
from io import BytesIO

from PIL import Image, ImageDraw

from app.services.clock.types import ClockInput

THUMBNAIL_SIDE = 96
THUMBNAIL_PADDING = 4


def clock_thumbnail(drawing: ClockInput) -> str:
    image = Image.new("L", (THUMBNAIL_SIDE, THUMBNAIL_SIDE), 255)
    pen = ImageDraw.Draw(image)
    side = max(drawing.canvas.width, drawing.canvas.height)
    span = THUMBNAIL_SIDE - 2 * THUMBNAIL_PADDING
    left = (THUMBNAIL_SIDE - drawing.canvas.width / side * span) / 2
    top = (THUMBNAIL_SIDE - drawing.canvas.height / side * span) / 2

    for stroke in drawing.strokes:
        if stroke.undone or not stroke.points:
            continue
        # Pointer capture даёт точки за холстом. Ограничиваем входные координаты для Pillow.
        points = [
            (
                round(left + max(-side, min(x, 2 * side)) / side * span),
                round(top + max(-side, min(y, 2 * side)) / side * span),
            )
            for x, y, _, _ in stroke.points
        ]
        if len(points) == 1:
            pen.point(points[0], fill=32)
        else:
            pen.line(points, fill=32, width=2, joint="curve")

    output = BytesIO()
    image.save(output, format="PNG")
    return "data:image/png;base64," + b64encode(output.getvalue()).decode("ascii")
