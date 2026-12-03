"""Графики PDF-отчёта (ТЗ 8.11, раздел 3): matplotlib Agg с DejaVu Sans, на выходе PNG.

matplotlib тяжёлый — импортируется лениво, только при генерации отчёта.
"""

from __future__ import annotations

from datetime import date
from io import BytesIO
from typing import Any

from app.services.pdf.fonts import FONTS_DIR
from app.services.report import config

COLORS = ("#1f5f8b", "#c0392b", "#2e8b57", "#8e44ad")  # домены: память, скорость, пространство, речь


def _pyplot() -> Any:
    import matplotlib

    matplotlib.use("Agg")
    from matplotlib import font_manager
    from matplotlib import pyplot as plt

    for name in ("DejaVuSans.ttf", "DejaVuSans-Bold.ttf"):
        font_manager.fontManager.addfont(str(FONTS_DIR / name))
    plt.rcParams.update({"font.family": "DejaVu Sans", "font.size": 8, "axes.spines.top": False})
    plt.rcParams["axes.spines.right"] = False
    return plt


def _png(fig: Any, plt: Any) -> bytes:
    out = BytesIO()
    fig.tight_layout()
    fig.savefig(out, format="png", dpi=config.CHART_DPI)
    plt.close(fig)
    return out.getvalue()


def _date_axis(ax: Any) -> None:
    from matplotlib import dates as mdates

    ax.xaxis.set_major_formatter(mdates.DateFormatter("%d.%m"))
    ax.xaxis.set_major_locator(mdates.AutoDateLocator(minticks=4, maxticks=10))


def index_chart(
    points: list[tuple[date, float]],
    mode_changes: list[date],
    excluded: list[date],
    start: date,
    end: date,
    label: str,
) -> bytes:
    """Индекс за период с полосой обычных колебаний 90–110, сменами режима и исключёнными проверками."""
    plt = _pyplot()
    fig, ax = plt.subplots(figsize=config.CHART_SIZE)
    low, high = config.INDEX_BAND
    ax.axhspan(low, high, color="#e6e6e6", zorder=0)
    ax.axhline(100, color="#999999", linewidth=0.8, zorder=1)
    if points:
        days, values = zip(*points, strict=True)
        ax.plot(days, values, color=COLORS[0], linewidth=1.6, zorder=3)
    for day in mode_changes:
        ax.axvline(day, color="#555555", linestyle="--", linewidth=0.9, zorder=2)
    if excluded:
        y = min([v for _, v in points] + [low]) - 4
        ax.scatter(excluded, [y] * len(excluded), marker="x", color="#c0392b", s=18, zorder=4)
    ax.set_xlim(start, end)
    ax.set_ylabel(label)
    _date_axis(ax)
    return _png(fig, plt)


def domains_chart(series: dict[str, list[tuple[date, float]]], start: date, end: date, title: str) -> bytes:
    """Уровни доменов (в тех же пунктах, что индекс) — по линии на домен."""
    plt = _pyplot()
    fig, ax = plt.subplots(figsize=config.CHART_SIZE)
    low, high = config.INDEX_BAND
    ax.axhspan(low, high, color="#e6e6e6", zorder=0)
    for color, (name, points) in zip(COLORS, series.items(), strict=False):
        if points:
            days, values = zip(*points, strict=True)
            ax.plot(days, values, color=color, linewidth=1.2, label=name)
    ax.set_xlim(start, end)
    ax.set_title(title, loc="left", fontsize=9)
    if any(series.values()):
        ax.legend(loc="lower right", bbox_to_anchor=(1.0, 1.0), fontsize=7, frameon=False, ncol=4)
    _date_axis(ax)
    return _png(fig, plt)
