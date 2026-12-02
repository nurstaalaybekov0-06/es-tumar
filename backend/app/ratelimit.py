"""Лимиты ТЗ 12. Хранилище в памяти одного воркера Uvicorn."""

from __future__ import annotations

from ipaddress import IPv6Address, ip_address
from math import ceil
from time import time

from limits import RateLimitItem, parse
from slowapi import Limiter
from slowapi.util import get_remote_address
from starlette.responses import Response
from starlette.types import Scope

from app.errors import error_response
from app.services.idcard import FOUND_NOTIFY_IP_LIMIT, FOUND_VIEW_LIMIT

GUEST_CLOCK_SCORE = parse("30/hour")
limiter = Limiter(key_func=get_remote_address, storage_uri="memory://", strategy="moving-window")


DEVICE_PAIR = parse("5/10 minutes")  # ТЗ 4.3: 5 попыток привязки за 10 минут с одного IP
FOUND_VIEW = parse(FOUND_VIEW_LIMIT)  # ТЗ 12: GET страницы нашедшего
FOUND_NOTIFY = parse(FOUND_NOTIFY_IP_LIMIT)  # ТЗ 12: «Сообщить родным»


def client_key(scope: Scope) -> str:
    """IP клиента; scope["client"] заполнен Uvicorn с учётом доверенных прокси (FORWARDED_ALLOW_IPS)."""
    if client := scope.get("client"):
        try:
            ip = ip_address(client[0])
        except ValueError:
            return "unknown"
        return str(ip.ipv4_mapped or ip) if isinstance(ip, IPv6Address) else str(ip)
    return "unknown"


def ip_rate_limit(scope: Scope, item: RateLimitItem, namespace: str) -> Response | None:
    """Ответ 429, если квота IP исчерпана; иначе None. IP в журнал не пишется (ТЗ 12)."""
    key = client_key(scope)
    strategy = limiter.limiter
    if strategy.hit(item, namespace, key):
        return None
    reset, _ = strategy.get_window_stats(item, namespace, key)
    return error_response(
        429,
        "RATE_LIMITED",
        "Too many requests",
        {"Retry-After": str(max(1, ceil(reset - time())))},
    )


def guest_clock_rate_limit(scope: Scope) -> Response | None:
    # Движок slowapi/limits без декоратора: квота проверяется до разбора тела, IP не попадает в журнал.
    return ip_rate_limit(scope, GUEST_CLOCK_SCORE, "guest_clock_score")


def device_pair_rate_limit(scope: Scope) -> Response | None:
    return ip_rate_limit(scope, DEVICE_PAIR, "device_pair")


def found_view_rate_limit(scope: Scope) -> Response | None:
    return ip_rate_limit(scope, FOUND_VIEW, "found_view")


def found_notify_rate_limit(scope: Scope) -> Response | None:
    return ip_rate_limit(scope, FOUND_NOTIFY, "found_notify")
