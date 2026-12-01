"""Обработка загружаемых фото и голоса (ТЗ 8.7.1, 9, 12)."""

from __future__ import annotations

import asyncio
import io
import math
import shutil
import struct
import sys
import wave
from pathlib import Path

import pytest
from PIL import Image

from app.services import media

needs_ffmpeg = pytest.mark.skipif(
    not (shutil.which("ffmpeg") and shutil.which("ffprobe")), reason="нужны ffmpeg и ffprobe"
)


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
    result = media.process_photo(raw, "image/jpeg")
    image = Image.open(io.BytesIO(result))
    assert image.format == "JPEG"
    assert image.size == (853, 1280)  # поворот по EXIF, длинная сторона 1280
    assert not image.getexif() and "exif" not in image.info


def test_small_photo_not_upscaled_png_converted() -> None:
    out = io.BytesIO()
    Image.new("RGBA", (300, 200), (0, 0, 0, 0)).save(out, "PNG")
    image = Image.open(io.BytesIO(media.process_photo(out.getvalue(), "image/png")))
    assert image.format == "JPEG" and image.size == (300, 200) and image.mode == "RGB"


@pytest.mark.parametrize("data", [b"", b"not an image", b"GIF89a" + b"\0" * 20])
def test_not_an_image_rejected(data: bytes) -> None:
    with pytest.raises(media.MediaError):
        media.process_photo(data, "image/jpeg")


def test_photo_size_limit() -> None:
    with pytest.raises(media.MediaTooLarge):
        media.process_photo(b"\xff" * (media.PHOTO_MAX_BYTES + 1), "image/jpeg")


def test_decompression_bomb_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Image, "MAX_IMAGE_PIXELS", 1000)
    with pytest.raises(media.MediaError):
        media.process_photo(jpeg_with_exif((100, 100)), "image/jpeg")


def test_photo_pixel_budget_checked_before_decode(monkeypatch: pytest.MonkeyPatch) -> None:
    raw = jpeg_with_exif((101, 100))
    monkeypatch.setattr(media, "PHOTO_MAX_PIXELS", 10_000)

    def do_not_decode(*args: object) -> None:
        pytest.fail("oversized image reached decoder")

    monkeypatch.setattr(Image.Image, "load", do_not_decode)
    with pytest.raises(media.MediaError):
        media.process_photo(raw, "image/jpeg")


@pytest.mark.parametrize("content_type", ["image/png", "application/octet-stream", "image/heic"])
def test_image_mime_must_match(content_type: str) -> None:
    with pytest.raises(media.MediaError):
        media.process_photo(jpeg_with_exif((30, 20)), content_type)


@needs_ffmpeg
async def test_voice_transcoded_to_m4a() -> None:
    result = await media.transcode_voice(wav(2), "audio/wav")
    assert result.content_type == "audio/mp4" and result.extension == "m4a"
    assert result.data[4:8] == b"ftyp"
    assert 1.5 < result.duration_s < 2.5


@needs_ffmpeg
async def test_voice_at_duration_limit_is_accepted() -> None:
    result = await media.transcode_voice(wav(media.VOICE_MAX_SECONDS), "audio/wav")
    assert result.duration_s == media.VOICE_MAX_SECONDS


@needs_ffmpeg
async def test_browser_webm_without_duration_header_and_mp4_are_supported(tmp_path: Path) -> None:
    source, target = tmp_path / "voice.wav", tmp_path / "voice.webm"
    source.write_bytes(wav(2))
    assert media.FFMPEG is not None
    await media._run(media.FFMPEG, "-i", str(source), "-c:a", "libopus", "-live", "1", str(target))
    webm = await media.transcode_voice(target.read_bytes(), "Audio/WebM; codecs=opus")
    assert 1.9 <= webm.duration_s <= 2.1
    mp4 = await media.transcode_voice(webm.data, "audio/mp4")
    assert 1.9 <= mp4.duration_s <= 2.1


@needs_ffmpeg
@pytest.mark.parametrize("over_limit", [0.25, 3])
async def test_voice_longer_than_limit_rejected(over_limit: float) -> None:
    with pytest.raises(media.MediaTooLong):
        await media.transcode_voice(wav(media.VOICE_MAX_SECONDS + over_limit), "audio/wav")


@needs_ffmpeg
async def test_voice_garbage_rejected() -> None:
    for data, mime in [
        (b"definitely not audio" * 50, "audio/webm"),
        (wav(2), "audio/mp4"),
        (wav(0), "audio/wav"),
    ]:
        with pytest.raises(media.MediaError):
            await media.transcode_voice(data, mime)


async def test_voice_size_limit() -> None:
    with pytest.raises(media.MediaTooLarge):
        await media.transcode_voice(b"\0" * (media.VOICE_MAX_BYTES + 1), "audio/webm")


@pytest.mark.parametrize("missing", ["FFMPEG", "FFPROBE"])
async def test_voice_cannot_bypass_processing(monkeypatch: pytest.MonkeyPatch, missing: str) -> None:
    monkeypatch.setattr(media, missing, None)
    with pytest.raises(media.MediaUnavailable):
        await media.transcode_voice(wav(2), "audio/wav")


async def test_audio_processor_is_killed_on_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    start = asyncio.create_subprocess_exec
    processes: list[asyncio.subprocess.Process] = []

    async def track_process(*args: str, **kwargs: object) -> asyncio.subprocess.Process:
        proc = await start(*args, **kwargs)
        processes.append(proc)
        return proc

    monkeypatch.setattr(asyncio, "create_subprocess_exec", track_process)
    monkeypatch.setattr(media, "FFMPEG_TIMEOUT_S", 0.01)
    with pytest.raises(media.MediaError, match="timed out"):
        await media._run(sys.executable, "-c", "import time; time.sleep(30)")
    assert len(processes) == 1 and processes[0].returncode is not None
