"""Фото и голос от семьи (ТЗ 8.7.1, 9, 12): Pillow без EXIF, ffmpeg → m4a (AAC) с ограничением длительности.

Файлы обрабатываются в памяти и во временной папке и сразу уходят в Storage —
на диске сервера ничего не остаётся.
"""

from __future__ import annotations

import asyncio
import io
import shutil
import tempfile
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageOps, UnidentifiedImageError

PHOTO_MAX_BYTES = 5 * 1024 * 1024
PHOTO_MAX_SIDE = 1280
PHOTO_QUALITY = 85
VOICE_MAX_BYTES = 2 * 1024 * 1024
VOICE_MAX_SECONDS = 20
VOICE_TOLERANCE_S = 0.5  # запись в браузере останавливается чуть позже 20 с
FFMPEG_TIMEOUT_S = 30
FFMPEG = shutil.which("ffmpeg")
FFPROBE = shutil.which("ffprobe")
ALLOWED_PHOTO_FORMATS = {"JPEG", "PNG", "WEBP", "HEIF", "MPO"}
AUDIO_EXTENSIONS = {
    "audio/webm": "webm",
    "audio/ogg": "ogg",
    "audio/mp4": "m4a",
    "audio/mpeg": "mp3",
    "audio/wav": "wav",
}


class MediaError(Exception):
    """Файл не распознан как фото или звук."""


class MediaTooLarge(MediaError):
    pass


class MediaTooLong(MediaError):
    pass


@dataclass(frozen=True)
class Audio:
    data: bytes
    content_type: str
    extension: str
    duration_s: float | None


def process_photo(data: bytes) -> bytes:
    """JPEG q85, длинная сторона ≤ 1280 px, ориентация по EXIF применена, метаданные удалены."""
    if len(data) > PHOTO_MAX_BYTES:
        raise MediaTooLarge
    try:
        with Image.open(io.BytesIO(data)) as image:
            if image.format not in ALLOWED_PHOTO_FORMATS:
                raise MediaError(f"unsupported format {image.format}")
            image.load()
            upright = ImageOps.exif_transpose(image)
            rgb = upright.convert("RGB")
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError, SyntaxError) as exc:
        raise MediaError("not an image") from exc
    rgb.thumbnail((PHOTO_MAX_SIDE, PHOTO_MAX_SIDE))
    out = io.BytesIO()
    rgb.save(out, "JPEG", quality=PHOTO_QUALITY, optimize=True)  # без exif= — метаданные не копируются
    return out.getvalue()


async def _run(*args: str) -> bytes:
    proc = await asyncio.create_subprocess_exec(
        *args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL
    )
    try:
        stdout, _ = await asyncio.wait_for(proc.communicate(), FFMPEG_TIMEOUT_S)
    except TimeoutError as exc:
        proc.kill()
        await proc.wait()
        raise MediaError("ffmpeg timeout") from exc
    if proc.returncode != 0:
        raise MediaError("ffmpeg failed")
    return stdout


async def transcode_voice(data: bytes, content_type: str = "audio/webm") -> Audio:
    """Голос семьи → m4a (AAC 64 кбит/с, моно), ≤ 20 с. Без ffmpeg — исходник как есть (ТЗ 8.3, п. 1)."""
    if len(data) > VOICE_MAX_BYTES:
        raise MediaTooLarge
    if FFMPEG is None:
        return Audio(data, content_type, AUDIO_EXTENSIONS.get(content_type, "bin"), None)
    with tempfile.TemporaryDirectory(prefix="es-voice-") as folder:
        source, target = Path(folder) / "in", Path(folder) / "out.m4a"
        source.write_bytes(data)
        # -t ограничивает работу ffmpeg; длительность проверяем по результату:
        # у webm из браузера её нет в заголовке.
        limit = str(VOICE_MAX_SECONDS + 2)
        await _run(
            FFMPEG,
            "-nostdin",
            "-y",
            "-i",
            str(source),
            "-t",
            limit,
            "-vn",
            "-ac",
            "1",
            "-c:a",
            "aac",
            "-b:a",
            "64k",
            str(target),
        )
        duration = await _duration(target)
        if duration > VOICE_MAX_SECONDS + VOICE_TOLERANCE_S:
            raise MediaTooLong
        return Audio(target.read_bytes(), "audio/mp4", "m4a", duration)


async def _duration(path: Path) -> float:
    if FFPROBE is None:
        raise MediaError("ffprobe missing")
    out = await _run(FFPROBE, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path))
    try:
        return float(out.decode().strip())
    except ValueError as exc:
        raise MediaError("no duration") from exc
