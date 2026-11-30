"""Задача 1.6: предобработка цифр и OnnxDigitRecognizer (ТЗ 8.1.6, 15.2)."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

from app.ml.digits import (
    MNIST_MEAN,
    MNIST_STD,
    MODEL_PATH,
    OnnxDigitRecognizer,
    RecognizerUnavailableError,
    load_recognizer,
    preprocess,
    render_glyph,
)
from app.services.clock.synthetic import make_clock
from app.services.clock.types import to_strokes

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "mnist_200.npz"
CENTER = 13.5


def glyph_strokes(label: str):
    strokes = [s for s in to_strokes(make_clock()) if s.phase == "numbers" and s.label == label]
    # первая цифра с этой меткой (у «4» и «5» по два штриха)
    first_order = strokes[0].order
    return [s for s in strokes if s.order - first_order < 2 and s.label == label][: 2 if label in "45" else 1]


def center_of_mass(img: np.ndarray) -> tuple[float, float]:
    ys, xs = np.indices(img.shape)
    total = img.sum()
    return float((ys * img).sum() / total), float((xs * img).sum() / total)


@pytest.mark.parametrize("label", list("0123456789"))
def test_render_is_28x28_with_centered_mass(label: str) -> None:
    img = render_glyph(glyph_strokes(label))
    assert img.shape == (28, 28) and img.dtype == np.float32
    assert 0.0 <= img.min() and img.max() <= 1.0 and img.max() > 0.9
    cy, cx = center_of_mass(img)
    assert abs(cy - CENTER) <= 1.0 and abs(cx - CENTER) <= 1.0  # ТЗ 15.2: ±1 px от центра


def test_long_side_is_about_20px() -> None:
    img = render_glyph(glyph_strokes("7"))
    rows = np.where(img.max(axis=1) > 0.1)[0]
    cols = np.where(img.max(axis=0) > 0.1)[0]
    long_side = max(rows[-1] - rows[0] + 1, cols[-1] - cols[0] + 1)
    assert 18 <= long_side <= 21


def test_scale_does_not_change_preprocessing() -> None:
    small = [s for s in to_strokes(make_clock(scale=0.5)) if s.label == "3"][:1]
    big = [s for s in to_strokes(make_clock(scale=2.0)) if s.label == "3"][:1]
    assert np.abs(render_glyph(small) - render_glyph(big)).mean() < 0.05


def test_preprocess_normalization() -> None:
    x = preprocess(glyph_strokes("1"))
    assert x.shape == (1, 28, 28) and x.dtype == np.float32
    background = (0.0 - MNIST_MEAN) / MNIST_STD
    assert x.min() == pytest.approx(background, abs=1e-5)
    assert x.max() <= (1.0 - MNIST_MEAN) / MNIST_STD + 1e-5


def test_degenerate_glyphs_do_not_crash() -> None:
    assert render_glyph([]).sum() == 0
    dot = render_glyph([np.array([[5.0, 5.0]])])
    assert dot.shape == (28, 28) and dot.sum() > 0
    line = render_glyph([np.array([[0.0, 0.0], [0.0, 10.0]])])
    cy, cx = center_of_mass(line)
    assert abs(cy - CENTER) <= 1 and abs(cx - CENTER) <= 1


def test_missing_model_is_reported() -> None:
    missing = Path("/nonexistent/digits.onnx")
    with pytest.raises(RecognizerUnavailableError):
        OnnxDigitRecognizer(missing)
    assert load_recognizer(missing) is None


def test_broken_model_file_is_reported(tmp_path: Path) -> None:
    bad = tmp_path / "digits.onnx"
    bad.write_bytes(b"not an onnx model")
    with pytest.raises(RecognizerUnavailableError):
        OnnxDigitRecognizer(bad)


@pytest.mark.skipif(
    not (MODEL_PATH.is_file() and FIXTURE.is_file()),
    reason="digits.onnx и mnist_200.npz появятся после обучения CNN командой (задача 1.1, ML отложено)",
)
def test_onnx_accuracy_on_mnist_200() -> None:
    data = np.load(FIXTURE)
    images, labels = data["images"], data["labels"]
    rec = OnnxDigitRecognizer()
    # Фикстура уже в формате MNIST: подаём нормированные изображения напрямую в сессию.
    x = ((images.astype(np.float32) / 255.0 - MNIST_MEAN) / MNIST_STD)[:, None, :, :]
    logits = np.concatenate([rec._session.run(None, {rec._input_name: xi[None]})[0] for xi in x])
    accuracy = float((logits.argmax(axis=1) == labels).mean())
    assert accuracy >= 0.97
