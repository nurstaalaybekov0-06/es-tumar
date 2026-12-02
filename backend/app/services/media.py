"""Фото и голос от семьи (ТЗ 8.7.1, 9, 12): Pillow без EXIF, ffmpeg → m4a (AAC) с ограничением длительности.

Файлы обрабатываются в памяти и во временной папке и сразу уходят в Storage —
на диске сервера ничего не остаётся.
"""

from __future__ import annotations

import asyncio
import io
import math
import shutil
import tempfile
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageOps, UnidentifiedImageError

PHOTO_MAX_BYTES = 5 * 1024 * 1024
PHOTO_MAX_PIXELS = 16_000_000
PHOTO_MAX_SIDE = 1280
PHOTO_QUALITY = 85
VOICE_MAX_BYTES = 2 * 1024 * 1024
VOICE_MAX_SECONDS = 20
FFMPEG_TIMEOUT_S = 15
FFMPEG_MAX_ALLOC = 32 * 1024 * 1024
FFMPEG = shutil.which("ffmpeg")
FFPROBE = shutil.which("ffprobe")
PHOTO_FORMATS = {"image/jpeg": "JPEG", "image/png": "PNG", "image/webp": "WEBP"}
AUDIO_DEMUXERS = {
    "audio/webm": "matroska",
    "audio/ogg": "ogg",
    "audio/mp4": "mov",
    "audio/mpeg": "mp3",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
}


class MediaError(Exception):
    """Файл не распознан как фото или звук."""


class MediaTooLarge(MediaError):
    pass


class MediaTooLong(MediaError):
    pass


class MediaUnavailable(MediaError):
    pass


@dataclass(frozen=True)
class Audio:
    data: bytes
    content_type: str
    extension: str
    duration_s: float


def _mime(content_type: str) -> str:
    return content_type.split(";", 1)[0].strip().lower()


def process_photo(data: bytes, content_type: str) -> bytes:
    """JPEG q85, длинная сторона ≤ 1280 px, ориентация по EXIF применена, метаданные удалены."""
    if len(data) > PHOTO_MAX_BYTES:
        raise MediaTooLarge
    photo_format = PHOTO_FORMATS.get(_mime(content_type))
    if photo_format is None:
        raise MediaError("unsupported image type")
    try:
        # Pillow распознаёт MPO тем же декодером, что и JPEG, и берёт первый кадр.
        with Image.open(io.BytesIO(data), formats=[photo_format]) as image:
            if image.width * image.height > PHOTO_MAX_PIXELS:
                raise MediaError("unsupported image dimensions")
            image.thumbnail((PHOTO_MAX_SIDE, PHOTO_MAX_SIDE))
            ImageOps.exif_transpose(image, in_place=True)
            rgb = image.convert("RGB")
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError, SyntaxError, ValueError) as exc:
        raise MediaError("not an image") from exc
    out = io.BytesIO()
    rgb.save(out, "JPEG", quality=PHOTO_QUALITY, optimize=True)  # без exif= — метаданные не копируются
    return out.getvalue()


async def _run(*args: str) -> bytes:
    try:
        proc = await asyncio.create_subprocess_exec(
            *args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL
        )
    except OSError as exc:
        raise MediaUnavailable("could not start audio processor") from exc
    try:
        stdout, _ = await asyncio.wait_for(proc.communicate(), FFMPEG_TIMEOUT_S)
    except (TimeoutError, asyncio.CancelledError) as exc:
        if proc.returncode is None:
            try:
                proc.kill()
            except ProcessLookupError:
                pass
        await proc.communicate()
        if isinstance(exc, TimeoutError):
            raise MediaError("audio processing timed out") from exc
        raise
    if proc.returncode != 0:
        raise MediaError("ffmpeg failed")
    return stdout


async def transcode_voice(
    data: bytes,
    content_type: str,
    max_seconds: int = VOICE_MAX_SECONDS,
    max_bytes: int = VOICE_MAX_BYTES,
) -> Audio:
    """Голос семьи → m4a (AAC 64 кбит/с, моно); по умолчанию ≤ 20 с (ТЗ 8.7.1, 8.18, 9, 12)."""
    if len(data) > max_bytes:
        raise MediaTooLarge
    demuxer = AUDIO_DEMUXERS.get(_mime(content_type))
    if demuxer is None:
        raise MediaError("unsupported audio type")
    if FFMPEG is None or FFPROBE is None:
        raise MediaUnavailable("ffmpeg or ffprobe missing")
    with tempfile.TemporaryDirectory(prefix="es-voice-") as folder:
        source, target = Path(folder) / "in", Path(folder) / "out.m4a"
        source.write_bytes(data)
        # -t ограничивает работу ffmpeg; длительность проверяем по результату:
        # у webm из браузера её нет в заголовке.
        await _run(
            FFMPEG,
            "-nostdin",
            "-v",
            "error",
            "-xerror",
            "-abort_on",
            "empty_output_stream",
            "-max_alloc",
            str(FFMPEG_MAX_ALLOC),
            "-filter_threads",
            "1",
            "-threads",
            "1",
            "-protocol_whitelist",
            "file",
            "-max_streams",
            "8",
            "-f",
            demuxer,
            "-i",
            str(source),
            "-t",
            str(max_seconds + 1),
            "-map",
            "0:a:0",
            "-map_metadata",
            "-1",
            "-map_chapters",
            "-1",
            "-af",
            "asetpts=N/SR/TB",
            "-ac",
            "1",
            "-ar",
            "48000",
            "-c:a",
            "aac",
            "-b:a",
            "64k",
            "-threads",
            "1",
            str(target),
        )
        duration = await _duration(FFPROBE, target)
        if duration > max_seconds:
            raise MediaTooLong
        return Audio(target.read_bytes(), "audio/mp4", "m4a", duration)


async def _duration(ffprobe: str, path: Path) -> float:
    out = await _run(ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path))
    try:
        duration = float(out)
    except ValueError as exc:
        raise MediaError("no duration") from exc
    if not math.isfinite(duration) or duration <= 0:
        raise MediaError("invalid duration")
    return duration
