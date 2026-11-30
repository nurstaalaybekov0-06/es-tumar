"""Распознаватель цифр: интерфейс и тестовая реализация (ТЗ 8.1.6).

`OnnxDigitRecognizer` (CNN в ONNX) — в `app/ml/digits.py`. Здесь — `LabelHintRecognizer` для тестов и
демо-данных: берёт метку из служебного поля `_label` синтетических штрихов.
"""

from __future__ import annotations

from typing import Protocol

import numpy as np

from app.services.clock.config import LABEL_HINT_CONFIDENCE
from app.services.clock.types import Stroke


class DigitRecognizer(Protocol):
    def predict(self, glyphs: list[list[Stroke]]) -> list[np.ndarray]:
        """Для каждого глифа (списка штрихов) — вероятности цифр 0–9 (сумма 1)."""
        ...


class LabelHintRecognizer:
    """Глиф с одной цифровой меткой → эта цифра с уверенностью 0.99; иначе равномерное распределение."""

    version = "label-hint"

    def predict(self, glyphs: list[list[Stroke]]) -> list[np.ndarray]:
        out: list[np.ndarray] = []
        for glyph in glyphs:
            labels = {s.label for s in glyph}
            if len(labels) == 1:
                (label,) = labels
                if label is not None and len(label) == 1 and label.isascii() and label.isdigit():
                    probs = np.full(10, (1.0 - LABEL_HINT_CONFIDENCE) / 9.0)
                    probs[int(label)] = LABEL_HINT_CONFIDENCE
                    out.append(probs)
                    continue
            out.append(np.full(10, 0.1))
        return out
