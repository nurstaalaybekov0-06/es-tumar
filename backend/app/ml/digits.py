"""Распознавание цифр CNN в ONNX (ТЗ 8.1.6).

Предобработка — одна и та же для инференса и для `ml/eval_digits.py`:
1. отрисовать штрихи (Pillow, чёрный фон, белая линия) на холсте bbox + отступы,
   толщина линии = max(2, round(0.12 * max(bbox_w, bbox_h)));
2. масштабировать так, чтобы длинная сторона стала 20 px (с сохранением пропорций);
3. поместить в 28×28 так, чтобы центр масс оказался в центре (как в MNIST);
4. нормировать в [0, 1], затем (x − 0.1307) / 0.3081.

Модель (`models/digits.onnx`, вход `input` [1,1,28,28], выход `logits` [1,10]) обучается командой
скриптом `ml/train_digits.py`. Сессия onnxruntime создаётся один раз на экземпляр распознавателя.
"""

from __future__ import annotations

import json
import math
from collections.abc import Sequence
from pathlib import Path
from typing import TYPE_CHECKING, Any

import numpy as np
from PIL import Image, ImageDraw

if TYPE_CHECKING:
    from app.services.clock.types import Stroke

MODELS_DIR = Path(__file__).resolve().parent / "models"
MODEL_PATH = MODELS_DIR / "digits.onnx"

MNIST_MEAN = 0.1307
MNIST_STD = 0.3081
IMAGE_SIZE = 28
DIGIT_BOX = 20  # длинная сторона цифры в пикселях 28×28
RENDER_SCALE = 16  # сглаживание мелких глифов при уменьшении до DIGIT_BOX
MAX_RENDER_SIDE = 256  # предел bbox растра до добавления отступов
LINE_WIDTH_RATIO = 0.12


def _point_arrays(strokes: Sequence[Any]) -> list[np.ndarray]:
    """Штрихи как массивы точек (N, 2): принимает `Stroke` (поле `pts`) или последовательности [x, y, ...]."""
    out: list[np.ndarray] = []
    for s in strokes:
        pts = getattr(s, "pts", s)
        arr = np.asarray(pts, dtype=float)
        if arr.ndim == 2 and arr.shape[0] > 0 and arr.shape[1] >= 2:
            out.append(arr[:, :2])
    return out


def render_glyph(strokes: Sequence[Any]) -> np.ndarray:
    """Шаги 1–3: изображение 28×28 (float32, 0..1), центр масс в центре."""
    arrays = _point_arrays(strokes)
    canvas = np.zeros((IMAGE_SIZE, IMAGE_SIZE), dtype=np.float32)
    if not arrays:
        return canvas
    allpts = np.concatenate(arrays)
    if not np.isfinite(allpts).all():
        return canvas

    x0, y0 = allpts.min(axis=0).tolist()
    x1, y1 = allpts.max(axis=0).tolist()
    bbox_w, bbox_h = x1 - x0, y1 - y0
    long_side = max(bbox_w, bbox_h)
    if not math.isfinite(long_side):
        # При прямом вызове с экстремальными float разность концов может переполниться.
        arrays = [arr * 0.5 for arr in arrays]
        x0, y0 = x0 * 0.5, y0 * 0.5
        bbox_w, bbox_h = x1 * 0.5 - x0, y1 * 0.5 - y0
        long_side = max(bbox_w, bbox_h)

    # Толщина в координатах штрихов. Масштаб растра одинаков для координат и толщины.
    width = max(2, round(LINE_WIDTH_RATIO * long_side))
    scale = MAX_RENDER_SIDE / long_side if long_side > MAX_RENDER_SIDE / RENDER_SCALE else RENDER_SCALE
    width = max(1, round(width * scale))
    pad = width
    w = math.ceil(bbox_w * scale) + 2 * pad + 1
    h = math.ceil(bbox_h * scale) + 2 * pad + 1
    img = Image.new("L", (w, h))
    draw = ImageDraw.Draw(img)
    radius = (width - 1) / 2
    for arr in arrays:
        pts = [tuple(point) for point in (arr - (x0, y0)) * scale + pad]
        if len(pts) > 1:
            draw.line(pts, fill=255, width=width, joint="curve")
        ends = (pts[0], pts[-1]) if len(pts) > 1 else pts
        for px, py in ends:
            draw.ellipse([px - radius, py - radius, px + radius, py + radius], fill=255)

    # Обрезка по чернилам (как в MNIST): в 20 px попадает сама цифра вместе с толщиной линии, без полей.
    ink = img.getbbox()
    if ink is None:
        return canvas
    img = img.crop(ink)
    w, h = img.size
    scale = DIGIT_BOX / max(w, h)
    small = img.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.Resampling.LANCZOS)
    digit = np.asarray(small, dtype=np.float32) / 255.0

    center = (IMAGE_SIZE - 1) / 2.0
    while (total := float(digit.sum())) > 0:
        ys, xs = np.indices(digit.shape)
        y = round(center - float((ys * digit).sum() / total))
        x = round(center - float((xs * digit).sum() / total))
        h, w = digit.shape
        if 0 <= y <= IMAGE_SIZE - h and 0 <= x <= IMAGE_SIZE - w:
            canvas[y : y + h, x : x + w] = digit
            break
        # Край, вышедший за холст, меняет центр масс. Пересчитываем его после обрезки.
        digit = digit[max(0, -y) : IMAGE_SIZE - y, max(0, -x) : IMAGE_SIZE - x]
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

    def __init__(self, model_path: Path = MODEL_PATH, meta_path: Path | None = None) -> None:
        try:
            model_exists = model_path.is_file()
        except OSError as exc:
            raise RecognizerUnavailableError("digit model cannot be accessed") from exc
        if not model_exists:
            raise RecognizerUnavailableError(f"digit model not found: {model_path.name}")
        try:
            import onnxruntime as ort  # тяжёлый импорт — только при создании

            options = ort.SessionOptions()
            options.intra_op_num_threads = 1
            options.inter_op_num_threads = 1
            session = ort.InferenceSession(str(model_path), options, providers=["CPUExecutionProvider"])
            inputs, outputs = session.get_inputs(), session.get_outputs()
        except Exception as exc:
            raise RecognizerUnavailableError("digit model cannot be loaded") from exc

        if len(inputs) != 1 or len(outputs) != 1:
            raise RecognizerUnavailableError("digit model must have one input and one output")
        input_meta, output_meta = inputs[0], outputs[0]
        input_shape, output_shape = input_meta.shape or [], output_meta.shape or []
        if input_meta.type != "tensor(float)" or input_shape[1:] != [1, IMAGE_SIZE, IMAGE_SIZE]:
            raise RecognizerUnavailableError("digit model input must be float32 [N, 1, 28, 28]")
        if output_shape[1:] != [10]:
            raise RecognizerUnavailableError("digit model output must have shape [N, 10]")
        batch_dim, output_batch_dim = input_shape[0], output_shape[0]
        if (isinstance(batch_dim, int) and batch_dim != 1) or (
            isinstance(output_batch_dim, int) and (batch_dim != 1 or output_batch_dim != 1)
        ):
            raise RecognizerUnavailableError("digit model batch must be fixed at 1 or dynamic")

        self._session = session
        self._input_name = input_meta.name
        self._fixed_batch = batch_dim == 1
        if meta_path is None:
            meta_path = model_path.with_name(f"{model_path.stem}_meta.json")
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            meta = {}
        except (OSError, ValueError) as exc:
            raise RecognizerUnavailableError("digit model metadata cannot be loaded") from exc
        if not isinstance(meta, dict):
            raise RecognizerUnavailableError("digit model metadata must be a JSON object")
        self.version = f"digits-cnn-{meta.get('version', '1.0')}"

    def predict(self, glyphs: list[list[Stroke]]) -> list[np.ndarray]:
        if not glyphs:
            return []
        batch = np.stack([preprocess(glyph) for glyph in glyphs])
        return list(self._predict_batch(batch))

    def _predict_batch(self, batch: np.ndarray) -> np.ndarray:
        """Вероятности цифр для нормированных изображений [N, 1, 28, 28]."""
        if self._fixed_batch:
            logits = np.concatenate(
                [self._session.run(None, {self._input_name: image[None]})[0] for image in batch]
            )
        else:
            logits = self._session.run(None, {self._input_name: batch})[0]
        return softmax(np.asarray(logits, dtype=np.float64))


def load_recognizer(model_path: Path = MODEL_PATH) -> OnnxDigitRecognizer | None:
    """Распознаватель для API или None, если модель недоступна."""
    try:
        return OnnxDigitRecognizer(model_path)
    except RecognizerUnavailableError:
        return None
