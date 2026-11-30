"""Распознавание цифр CNN в ONNX (ТЗ 8.1.6).

Предобработка — одна и та же для инференса и для `ml/eval_digits.py`:
1. отрисовать штрихи (Pillow, чёрный фон, белая линия) на холсте bbox + отступы,
   толщина линии = max(2, round(0.12 * max(bbox_w, bbox_h)));
2. масштабировать так, чтобы длинная сторона стала 20 px (с сохранением пропорций);
3. поместить в 28×28 так, чтобы центр масс оказался в центре (как в MNIST);
4. нормировать в [0, 1], затем (x − 0.1307) / 0.3081.

Модель (`models/digits.onnx`, вход `input` [N,1,28,28], выход `logits` [N,10]) обучается командой
скриптом `ml/train_digits.py`; сессия onnxruntime создаётся один раз при старте.
"""

from __future__ import annotations

import json
import math
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw

MODELS_DIR = Path(__file__).resolve().parent / "models"
MODEL_PATH = MODELS_DIR / "digits.onnx"
META_PATH = MODELS_DIR / "digits_meta.json"

MNIST_MEAN = 0.1307
MNIST_STD = 0.3081
IMAGE_SIZE = 28
DIGIT_BOX = 20  # длинная сторона цифры в пикселях 28×28
RENDER_LONG_SIDE = 80  # отрисовка с запасом, затем сглаженное уменьшение до DIGIT_BOX
LINE_WIDTH_RATIO = 0.12


def _point_arrays(strokes: Sequence[Any]) -> list[np.ndarray]:
    """Штрихи как массивы точек (N, 2): принимает `Stroke` (поле `pts`) или последовательности [x, y, ...]."""
    out: list[np.ndarray] = []
    for s in strokes:
        pts = getattr(s, "pts", s)
        arr = np.asarray(pts, dtype=float)
        if arr.ndim == 2 and arr.shape[0] > 0:
            out.append(arr[:, :2])
    return out


def render_glyph(strokes: Sequence[Any]) -> np.ndarray:
    """Шаги 1–3: изображение 28×28 (float32, 0..1), центр масс в центре."""
    arrays = _point_arrays(strokes)
    canvas = np.zeros((IMAGE_SIZE, IMAGE_SIZE), dtype=np.float32)
    if not arrays:
        return canvas
    allpts = np.concatenate(arrays)
    x0, y0 = allpts.min(axis=0)
    x1, y1 = allpts.max(axis=0)
    long_side = max(x1 - x0, y1 - y0)
    if not math.isfinite(long_side):
        return canvas
    long_side = max(long_side, 1e-6)

    # Отрисовка в масштабе RENDER_LONG_SIDE: толщина 0.12 * длинной стороны, как в ТЗ, но без потери деталей.
    k = RENDER_LONG_SIDE / long_side
    width = max(2, round(LINE_WIDTH_RATIO * RENDER_LONG_SIDE))
    pad = width
    w = max(1, round((x1 - x0) * k)) + 2 * pad
    h = max(1, round((y1 - y0) * k)) + 2 * pad
    img = Image.new("L", (w, h), 0)
    draw = ImageDraw.Draw(img)
    for arr in arrays:
        pts = [((x - x0) * k + pad, (y - y0) * k + pad) for x, y in arr]
        if len(pts) == 1:
            px, py = pts[0]
            draw.ellipse([px - width / 2, py - width / 2, px + width / 2, py + width / 2], fill=255)
        else:
            draw.line(pts, fill=255, width=width, joint="curve")
            for px, py in (pts[0], pts[-1]):  # круглые концы
                draw.ellipse([px - width / 2, py - width / 2, px + width / 2, py + width / 2], fill=255)

    # Обрезка по чернилам (как в MNIST): в 20 px попадает сама цифра вместе с толщиной линии, без полей.
    ink = img.getbbox()
    if ink is None:
        return canvas
    img = img.crop(ink)
    w, h = img.size
    scale = DIGIT_BOX / max(w, h)
    small = img.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.Resampling.LANCZOS)
    digit = np.asarray(small, dtype=np.float32) / 255.0

    total = float(digit.sum())
    if total <= 0:
        return canvas
    ys, xs = np.indices(digit.shape)
    com_y = float((ys * digit).sum() / total)
    com_x = float((xs * digit).sum() / total)
    center = (IMAGE_SIZE - 1) / 2.0
    off_y = round(center - com_y)
    off_x = round(center - com_x)

    dh, dw = digit.shape
    # Вставка с обрезкой краёв, если центр масс уводит цифру за границу.
    ty0, tx0 = max(0, off_y), max(0, off_x)
    sy0, sx0 = max(0, -off_y), max(0, -off_x)
    ty1 = min(IMAGE_SIZE, off_y + dh)
    tx1 = min(IMAGE_SIZE, off_x + dw)
    if ty1 > ty0 and tx1 > tx0:
        canvas[ty0:ty1, tx0:tx1] = digit[sy0 : sy0 + (ty1 - ty0), sx0 : sx0 + (tx1 - tx0)]
    return canvas


def preprocess(strokes: Sequence[Any]) -> np.ndarray:
    """Шаги 1–4: нормированный вход CNN (1, 28, 28) float32."""
    img = render_glyph(strokes)
    return ((img - MNIST_MEAN) / MNIST_STD).astype(np.float32)[None, :, :]


def softmax(logits: np.ndarray) -> np.ndarray:
    z = logits - logits.max(axis=-1, keepdims=True)
    e = np.exp(z)
    return e / e.sum(axis=-1, keepdims=True)


class RecognizerUnavailableError(RuntimeError):
    """Файл модели отсутствует или не загружается."""


class OnnxDigitRecognizer:
    """Прод-распознаватель: CNN в ONNX, батч всех кандидат-цифр одного рисунка → softmax."""

    def __init__(self, model_path: Path = MODEL_PATH, meta_path: Path = META_PATH) -> None:
        if not model_path.is_file():
            raise RecognizerUnavailableError(f"digit model not found: {model_path.name}")
        import onnxruntime as ort  # тяжёлый импорт — только при создании

        options = ort.SessionOptions()
        options.intra_op_num_threads = 1
        options.inter_op_num_threads = 1
        try:
            self._session = ort.InferenceSession(str(model_path), options, providers=["CPUExecutionProvider"])
        except Exception as exc:  # битый файл модели
            raise RecognizerUnavailableError("digit model cannot be loaded") from exc
        inp = self._session.get_inputs()[0]
        self._input_name = inp.name
        batch_dim = inp.shape[0] if inp.shape else None
        self._fixed_batch = isinstance(batch_dim, int) and batch_dim == 1
        meta: dict[str, Any] = {}
        if meta_path.is_file():
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
        self.version = f"digits-cnn-{meta.get('version', '1.0')}"

    def predict(self, glyphs: list[list[Any]]) -> list[np.ndarray]:
        if not glyphs:
            return []
        batch = np.stack([preprocess(g) for g in glyphs]).astype(np.float32)  # (N, 1, 28, 28)
        if self._fixed_batch:
            logits = np.concatenate([self._session.run(None, {self._input_name: x[None]})[0] for x in batch])
        else:
            logits = self._session.run(None, {self._input_name: batch})[0]
        return list(softmax(np.asarray(logits, dtype=np.float64)))


def load_recognizer(model_path: Path = MODEL_PATH) -> OnnxDigitRecognizer | None:
    """Распознаватель для API: None, если модели ещё нет (её обучает команда, ТЗ 8.1.6)."""
    try:
        return OnnxDigitRecognizer(model_path)
    except RecognizerUnavailableError:
        return None
