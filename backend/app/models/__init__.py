"""Все модели БД (ТЗ 9). Импорт этого пакета регистрирует таблицы в `Base.metadata`."""

from app.models.alerts import Alert, DoctorShare, LocationPing, TelegramLink, TelegramLinkToken
from app.models.base import Base
from app.models.cards import AlbumItem, DigitSample, FamilyMessage, IdCard, IdCardScan
from app.models.checks import Baseline, ClockTest, ElderSession, GameResult, IndexSnapshot, SpeechTest
from app.models.core import (
    CareCircleMember,
    CareRecipient,
    Device,
    Invite,
    PairingCode,
    Profile,
    PushSubscription,
    Relative,
)
from app.models.observations import JournalEntry, Questionnaire
from app.models.reminders import Reminder, ReminderEvent

__all__ = [
    "AlbumItem",
    "Alert",
    "Base",
    "Baseline",
    "CareCircleMember",
    "CareRecipient",
    "ClockTest",
    "Device",
    "DigitSample",
    "DoctorShare",
    "ElderSession",
    "FamilyMessage",
    "GameResult",
    "IdCard",
    "IdCardScan",
    "IndexSnapshot",
    "Invite",
    "JournalEntry",
    "LocationPing",
    "PairingCode",
    "Profile",
    "PushSubscription",
    "Questionnaire",
    "Relative",
    "Reminder",
    "ReminderEvent",
    "SpeechTest",
    "TelegramLink",
    "TelegramLinkToken",
]
