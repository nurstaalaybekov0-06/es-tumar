"""Лимиты ТЗ 12. Хранилище в памяти одного воркера Uvicorn."""

from __future__ import annotations

from ipaddress import IPv6Address, ip_address
from math import ceil
from time import time

from limits import parse
from slowapi import Limiter
from slowapi.util import get_remote_address
from starlette.responses import Response
from starlette.types import Scope

from app.errors import error_response

GUEST_CLOCK_SCORE = parse("30/hour")
limiter = Limiter(key_func=get_remote_address, storage_uri="memory://", strategy="moving-window")


def guest_clock_rate_limit(scope: Scope) -> Response | None:
    # scope["client"] заполнен Uvicorn с учётом настроенных доверенных прокси.
    key = "unknown"
    if client := scope.get("client"):
        try:
            ip = ip_address(client[0])
        except ValueError:
            pass
        else:
            key = str(ip.ipv4_mapped or ip) if isinstance(ip, IPv6Address) else str(ip)
    # Движок slowapi/limits без декоратора, который проверяет квоту после разбора тела
    # и пишет IP в журнал при превышении.
    strategy = limiter.limiter
    if strategy.hit(GUEST_CLOCK_SCORE, "guest_clock_score", key):
        return None
    reset, _ = strategy.get_window_stats(GUEST_CLOCK_SCORE, "guest_clock_score", key)
    return error_response(
        429,
        "RATE_LIMITED",
        "Too many requests",
        {"Retry-After": str(max(1, ceil(reset - time())))},
    )
