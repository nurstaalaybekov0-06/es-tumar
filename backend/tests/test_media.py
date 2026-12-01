"""Обработка загружаемых фото и голоса (ТЗ 8.7.1, 9, 12)."""

from __future__ import annotations

import io
import math
import shutil
import struct
import wave

import pytest
from PIL import Image

from app.services import media

needs_ffmpeg = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg не установлен")


def jpeg_with_exif(size: tuple[int, int] = (3000, 2000)) -> bytes:
    image = Image.new("RGB", size, (200, 30, 30))
    exif = Image.Exif()
    exif[0x0112] = 6  # Orientation: повернуть на 90°
    exif[0x010F] = "PhoneMaker"
    exif[0x8825] = {2: (42.0, 52.0, 0.0)}  # GPSInfo
    out = io.BytesIO()
    image.save(out, "JPEG", exif=exif)
    return out.getvalue()


def wav(seconds: float, rate: int = 8000) -> bytes:
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        frames = int(seconds * rate)
        w.writeframes(b"".join(struct.pack("<h", int(8000 * math.sin(i / 10))) for i in range(frames)))
    return out.getvalue()


def test_photo_resized_rotated_and_without_exif() -> None:
    raw = jpeg_with_exif()
    assert Image.open(io.BytesIO(raw)).getexif()  # исходник с EXIF
    result = media.process_photo(raw)
    image = Image.open(io.BytesIO(result))
    assert image.format == "JPEG"
    assert image.size == (853, 1280)  # поворот по EXIF, длинная сторона 1280
    assert not image.getexif() and "exif" not in image.info


def test_small_photo_not_upscaled_png_converted() -> None:
    out = io.BytesIO()
    Image.new("RGBA", (300, 200), (0, 0, 0, 0)).save(out, "PNG")
    image = Image.open(io.BytesIO(media.process_photo(out.getvalue())))
    assert image.format == "JPEG" and image.size == (300, 200) and image.mode == "RGB"


@pytest.mark.parametrize("data", [b"", b"not an image", b"GIF89a" + b"\0" * 20])
def test_not_an_image_rejected(data: bytes) -> None:
    with pytest.raises(media.MediaError):
        media.process_photo(data)


def test_photo_size_limit() -> None:
    with pytest.raises(media.MediaTooLarge):
        media.process_photo(b"\xff" * (media.PHOTO_MAX_BYTES + 1))


def test_decompression_bomb_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Image, "MAX_IMAGE_PIXELS", 1000)
    with pytest.raises(media.MediaError):
        media.process_photo(jpeg_with_exif((100, 100)))


@needs_ffmpeg
async def test_voice_transcoded_to_m4a() -> None:
    result = await media.transcode_voice(wav(2))
    assert result.content_type == "audio/mp4" and result.extension == "m4a"
    assert result.data[4:8] == b"ftyp"
    assert 1.5 < result.duration_s < 2.5


@needs_ffmpeg
async def test_voice_longer_than_limit_rejected() -> None:
    with pytest.raises(media.MediaTooLong):
        await media.transcode_voice(wav(media.VOICE_MAX_SECONDS + 3))


@needs_ffmpeg
async def test_voice_garbage_rejected() -> None:
    with pytest.raises(media.MediaError):
        await media.transcode_voice(b"definitely not audio" * 50)


async def test_voice_size_limit() -> None:
    with pytest.raises(media.MediaTooLarge):
        await media.transcode_voice(b"\0" * (media.VOICE_MAX_BYTES + 1))


async def test_voice_without_ffmpeg_keeps_original(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(media, "FFMPEG", None)
    result = await media.transcode_voice(b"webm-bytes", content_type="audio/webm")
    assert (result.data, result.content_type, result.extension, result.duration_s) == (
        b"webm-bytes",
        "audio/webm",
        "webm",
        None,
    )
