"""Инструменты разработки (ТЗ 8.1.6, 10.1): сбор нарисованных цифр. Только при DEV_TOOLS=true, иначе 404."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_session
from app.errors import not_found
from app.models import DigitSample

MAX_SAMPLE_STROKES = 20
MAX_SAMPLE_POINTS = 2000
MAX_EXPORT = 10_000


def require_dev_tools(request: Request) -> None:
    if not request.app.state.settings.DEV_TOOLS:
        raise not_found()


router = APIRouter(prefix="/dev", tags=["dev"], dependencies=[Depends(require_dev_tools)])

SamplePoint = Annotated[list[float], Field(min_length=2, max_length=4)]


class DigitSampleIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    label: Annotated[int, Field(ge=0, le=9)]
    strokes: Annotated[list[list[SamplePoint]], Field(min_length=1, max_length=MAX_SAMPLE_STROKES)]
    author: Annotated[str, Field(max_length=64)] | None = None

    @field_validator("strokes")
    @classmethod
    def _limit_points(cls, strokes: list[list[list[float]]]) -> list[list[list[float]]]:
        if sum(len(s) for s in strokes) > MAX_SAMPLE_POINTS:
            raise ValueError(f"too many points (> {MAX_SAMPLE_POINTS})")
        return strokes


class DigitSampleCreated(BaseModel):
    id: uuid.UUID


class DigitSampleOut(BaseModel):
    id: uuid.UUID
    label: int
    strokes: list[list[list[float]]]
    author: str | None
    created_at: datetime


@router.post("/digit-samples", response_model=DigitSampleCreated, status_code=201)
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
) -> list[DigitSampleOut]:
    rows = await session.scalars(select(DigitSample).order_by(DigitSample.created_at).limit(MAX_EXPORT))
    return [
        DigitSampleOut(id=r.id, label=r.label, strokes=r.strokes, author=r.author, created_at=r.created_at)
        for r in rows
    ]
