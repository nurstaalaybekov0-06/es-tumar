"""Задача 1.6: предобработка цифр и OnnxDigitRecognizer (ТЗ 8.1.6, 15.2)."""

from __future__ import annotations

from pathlib import Path
from time import perf_counter
from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np
import onnxruntime as ort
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
from app.services.clock.scorer import score_clock
from app.services.clock.synthetic import make_clock
from app.services.clock.types import Stroke, to_strokes

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "mnist_200.npz"
CENTER = 13.5


def glyph_strokes(label: str) -> list[Stroke]:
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


def test_thickness_uses_source_bbox() -> None:
    short = render_glyph([[(0, 0), (0, 6)]])
    long = render_glyph([[(0, 0), (0, 80)]])
    # Минимум 2 px у короткого штриха даёт большую относительную толщину.
    assert short[13].sum() > 2 * long[13].sum()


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


def test_asymmetric_glyph_is_centered_after_clipping() -> None:
    strokes = [[(0, y), (17, y)] for y in range(18)] + [[(95, 8.5)]]
    cy, cx = center_of_mass(render_glyph(strokes))
    assert abs(cy - CENTER) <= 0.5 and abs(cx - CENTER) <= 0.5


def test_extreme_coordinates_do_not_increase_raster_size() -> None:
    huge = render_glyph([[(-1e308, -1e308), (1e308, 1e308)]])
    reference = render_glyph([[(0, 0), (256, 256)]])
    assert huge.max() > 0.9
    np.testing.assert_allclose(huge, reference, atol=1 / 255)


@pytest.mark.parametrize("coordinate", [float("nan"), float("inf"), -float("inf")])
def test_nonfinite_coordinates_produce_blank_glyph(coordinate: float) -> None:
    assert not render_glyph([[(0, 0), (1, coordinate)]]).any()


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
    assert load_recognizer(bad) is None


@pytest.fixture
def stub_onnx(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[Path, Mock]:
    model = tmp_path / "example.onnx"
    model.touch()
    session = Mock()
    session.get_inputs.return_value = [
        SimpleNamespace(name="pixels", shape=["batch", 1, 28, 28], type="tensor(float)")
    ]
    session.get_outputs.return_value = [SimpleNamespace(name="logits", shape=["batch", 10])]

    def run(output_names: list[str] | None, feed: dict[str, np.ndarray]) -> list[np.ndarray]:
        images = feed["pixels"]
        assert images.shape[1:] == (1, 28, 28) and images.dtype == np.float32
        logits = np.tile(np.arange(10, dtype=np.float32) + 10_000, (len(images), 1))
        return [logits]

    session.run.side_effect = run
    constructor = Mock(return_value=session)
    monkeypatch.setattr(ort, "InferenceSession", constructor)
    return model, constructor


@pytest.mark.parametrize("batch_dim", [1, "batch", None])
def test_predict_uses_the_session_batch_shape(
    batch_dim: int | str | None, stub_onnx: tuple[Path, Mock]
) -> None:
    model, constructor = stub_onnx
    session = constructor.return_value
    session.get_inputs.return_value[0].shape[0] = batch_dim
    session.get_outputs.return_value[0].shape[0] = batch_dim
    model.with_name("example_meta.json").write_text('{"version": "test"}', encoding="utf-8")
    recognizer = OnnxDigitRecognizer(model)
    assert recognizer.version == "digits-cnn-test"

    assert recognizer.predict([]) == []
    session.run.assert_not_called()
    glyphs = [glyph_strokes("3"), glyph_strokes("5")]
    probabilities = np.stack(recognizer.predict(glyphs))
    feeds = [call.args[1]["pixels"] for call in session.run.call_args_list]
    assert [len(batch) for batch in feeds] == ([1, 1] if batch_dim == 1 else [2])
    np.testing.assert_array_equal(np.concatenate(feeds), np.stack([preprocess(glyph) for glyph in glyphs]))
    expected = np.exp(np.arange(10) - 9)
    np.testing.assert_allclose(probabilities, np.tile(expected / expected.sum(), (2, 1)))

    recognizer.predict(glyphs[:1])
    constructor.assert_called_once()
    options = constructor.call_args.args[1]
    assert options.intra_op_num_threads == options.inter_op_num_threads == 1
    assert constructor.call_args.kwargs["providers"] == ["CPUExecutionProvider"]


@pytest.mark.parametrize("batch_dim", [0, 2])
def test_invalid_model_batch_is_reported(batch_dim: int, stub_onnx: tuple[Path, Mock]) -> None:
    model, constructor = stub_onnx
    constructor.return_value.get_inputs.return_value[0].shape[0] = batch_dim
    with pytest.raises(RecognizerUnavailableError, match="batch"):
        OnnxDigitRecognizer(model)


@pytest.mark.parametrize("metadata", ["{", "[]"])
def test_invalid_metadata_is_reported(metadata: str, stub_onnx: tuple[Path, Mock]) -> None:
    model, _ = stub_onnx
    model.with_name("example_meta.json").write_text(metadata, encoding="utf-8")
    with pytest.raises(RecognizerUnavailableError, match="metadata"):
        OnnxDigitRecognizer(model)


@pytest.mark.skipif(
    not (MODEL_PATH.is_file() and FIXTURE.is_file()),
    reason="digits.onnx и mnist_200.npz появятся после обучения CNN командой (задача 1.1, ML отложено)",
)
def test_onnx_accuracy_on_mnist_200() -> None:
    with np.load(FIXTURE) as data:
        images, labels = data["images"], data["labels"]
    assert images.shape == (200, 28, 28) and images.dtype == np.uint8
    assert labels.shape == (200,) and np.issubdtype(labels.dtype, np.integer)
    assert ((0 <= labels) & (labels <= 9)).all()
    rec = OnnxDigitRecognizer()
    # Фикстура уже в формате MNIST: подаём нормированные изображения напрямую в сессию.
    x = ((images.astype(np.float32) / 255.0 - MNIST_MEAN) / MNIST_STD)[:, None, :, :]
    probabilities = rec._predict_batch(x)
    assert probabilities.shape == (200, 10)
    accuracy = float((probabilities.argmax(axis=1) == labels).mean())
    assert accuracy >= 0.97

    clock = make_clock()
    started = perf_counter()
    score_clock(clock, rec)
    assert perf_counter() - started <= 1.5
