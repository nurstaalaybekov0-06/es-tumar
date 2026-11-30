"""Инструменты разработки (ТЗ 8.1.6, 10.1): сбор нарисованных цифр. Только при DEV_TOOLS=true, иначе 404."""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, FiniteFloat, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncScalarResult, AsyncSession

from app.db import get_session
from app.errors import ErrorResponse
from app.middleware import MAX_JSON_BODY, BodySizeLimitRoute
from app.models import DigitSample

MAX_SAMPLE_STROKES = 20
MAX_SAMPLE_POINTS = 2000
MAX_EXPORT = 10_000
EXPORT_BATCH_SIZE = 64

router = APIRouter(prefix="/dev", tags=["dev"], route_class=BodySizeLimitRoute)

SampleValue = Annotated[FiniteFloat, Field(strict=True)]
SamplePoint = Annotated[list[SampleValue], Field(min_length=2, max_length=4)]
SampleStroke = Annotated[list[SamplePoint], Field(min_length=1, max_length=MAX_SAMPLE_POINTS)]


class DigitSampleIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    label: Annotated[int, Field(strict=True, ge=0, le=9)]
    strokes: Annotated[list[SampleStroke], Field(min_length=1, max_length=MAX_SAMPLE_STROKES)]
    author: Annotated[str, Field(max_length=64)] | None = None

    @field_validator("strokes")
    @classmethod
    def _validate_strokes(cls, strokes: list[list[list[float]]]) -> list[list[list[float]]]:
        if sum(len(s) for s in strokes) > MAX_SAMPLE_POINTS:
            raise ValueError(f"too many points (> {MAX_SAMPLE_POINTS})")
        for stroke in strokes:
            point_size = len(stroke[0])
            if any(len(point) != point_size for point in stroke):
                raise ValueError("points in a stroke must have the same number of values")
        return strokes

    @field_validator("author")
    @classmethod
    def _validate_author(cls, author: str | None) -> str | None:
        if author is not None:
            author.encode("utf-8")
            if "\0" in author:
                raise ValueError("author cannot contain a NUL character")
        return author


class DigitSampleCreated(BaseModel):
    id: uuid.UUID


class DigitSampleOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    label: int
    strokes: list[list[list[float]]]
    author: str | None
    created_at: datetime


@router.post(
    "/digit-samples",
    response_model=DigitSampleCreated,
    status_code=201,
    max_body_size=MAX_JSON_BODY,
    responses={413: {"model": ErrorResponse, "description": "Тело запроса больше 1 МБ"}},
)
async def save_digit_sample(
    body: DigitSampleIn, session: Annotated[AsyncSession, Depends(get_session)]
) -> DigitSampleCreated:
    sample = DigitSample(label=body.label, strokes=body.strokes, author=body.author)
    session.add(sample)
    await session.commit()
    return DigitSampleCreated(id=sample.id)


@router.get("/digit-samples/export", response_model=list[DigitSampleOut])
async def export_digit_samples(
    session: Annotated[AsyncSession, Depends(get_session)],
) -> StreamingResponse:
    query = (
        select(DigitSample)
        .order_by(DigitSample.created_at, DigitSample.id)
        .limit(MAX_EXPORT)
        .execution_options(yield_per=EXPORT_BATCH_SIZE)
    )
    rows = await session.stream_scalars(query)
    return StreamingResponse(_sample_json(rows), media_type="application/json")


async def _sample_json(rows: AsyncScalarResult[DigitSample]) -> AsyncIterator[str]:
    try:
        yield "["
        separator = ""
        async for row in rows:
            yield separator + DigitSampleOut.model_validate(row).model_dump_json()
            separator = ","
        yield "]"
    except Exception:
        # После начала ответа ASGI-сервер журналирует ошибки потока. Не передаём ему содержимое строк БД.
        raise RuntimeError("DIGIT_SAMPLE_EXPORT_FAILED") from None
