"""PDF карточки «Если я потерялся» для печати (ТЗ 8.17.1).

Лист A4 с тремя форматами для вырезания: карточка в кошелёк 85×55 мм, наклейка 40×40 мм (QR + одна
строка), бирка 70×30 мм. Тексты на двух языках: выбранный — первым. Без фамилии, адреса и медицинских данных.
"""

from __future__ import annotations

from dataclasses import dataclass
from io import BytesIO

from reportlab.graphics import renderPDF
from reportlab.graphics.barcode.qr import QrCodeWidget
from reportlab.graphics.shapes import Drawing
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.lib.utils import simpleSplit
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.pdfgen.canvas import Canvas

from app.i18n.findings import Lang
from app.i18n.id_card import ID_CARD
from app.services.pdf.fonts import BOLD, REGULAR, register_fonts

# Размеры форматов (мм) — ТЗ 8.17.1.
WALLET = (85, 55)
STICKER = (40, 40)
TAG = (70, 30)
MARGIN = 15 * mm
GAP = 8 * mm
PAD = 3 * mm
MIN_FONT = 4.0
STICKERS_PER_ROW = 4
STICKER_ROWS = 2
QR_LEVEL = "M"  # 15% восстановления: карточка мнётся в кошельке


@dataclass(frozen=True)
class CardPrint:
    url: str
    shown_name: str
    phones: list[tuple[str, str]]  # (имя родного, телефон)
    show_memory_line: bool
    lang: Lang


def _langs(primary: Lang) -> tuple[Lang, Lang]:
    return (primary, "ru" if primary == "ky" else "ky")


def _fit(text: str, font: str, size: float, width: float) -> float:
    """Размер шрифта, при котором строка помещается в ширину (не меньше MIN_FONT)."""
    while size > MIN_FONT and stringWidth(text, font, size) > width:
        size -= 0.25
    return size


class _Sheet:
    def __init__(self, canvas: Canvas) -> None:
        self.c = canvas

    def qr(self, url: str, x: float, y: float, size: float) -> None:
        widget = QrCodeWidget(url, barLevel=QR_LEVEL)
        x0, y0, x1, y1 = widget.getBounds()
        drawing = Drawing(size, size, transform=[size / (x1 - x0), 0, 0, size / (y1 - y0), 0, 0])
        drawing.add(widget)
        renderPDF.draw(drawing, self.c, x, y)

    def cut_box(self, x: float, y: float, w: float, h: float) -> None:
        self.c.saveState()
        self.c.setDash(3, 2)
        self.c.setLineWidth(0.5)
        self.c.roundRect(x, y, w, h, 2 * mm)
        self.c.restoreState()

    def lines(self, text: str, font: str, size: float, x: float, top: float, width: float) -> float:
        """Текст с переносом от верхней границы `top`; возвращает новую верхнюю границу."""
        self.c.setFont(font, size)
        for line in simpleSplit(text, font, size, width):
            top -= size * 1.15
            self.c.drawString(x, top, line)
        return top

    def one_line(self, text: str, font: str, size: float, x: float, top: float, width: float) -> float:
        size = _fit(text, font, size, width)
        self.c.setFont(font, size)
        top -= size * 1.15
        self.c.drawString(x, top, text)
        return top


def _wallet(sheet: _Sheet, card: CardPrint, x: float, y: float) -> None:
    w, h = WALLET[0] * mm, WALLET[1] * mm
    first, second = _langs(card.lang)
    sheet.cut_box(x, y, w, h)
    qr = 28 * mm
    sheet.qr(card.url, x + w - PAD - qr, y + h - PAD - qr, qr)
    left = x + PAD
    width = w - 3 * PAD - qr
    top = y + h - PAD
    top = sheet.lines(ID_CARD[first]["help"], BOLD, 7.5, left, top, width)
    top = sheet.lines(ID_CARD[second]["help"], REGULAR, 6, left, top, width) - 1.5 * mm
    top = sheet.one_line(card.shown_name, BOLD, 14, left, top, width) - 1 * mm
    if card.show_memory_line:
        top = sheet.lines(ID_CARD[first]["memory"], REGULAR, 6, left, top, width)
        top = sheet.lines(ID_CARD[second]["memory"], REGULAR, 5.5, left, top, width) - 1 * mm
    for name, phone in card.phones:
        top = sheet.one_line(f"{name}: {phone}", BOLD, 7.5, left, top, width)
    bottom = y + PAD
    caption_width = w - 2 * PAD
    # Подпись под всей карточкой: снизу вверх, чтобы не наехать на телефоны.
    second_lines = simpleSplit(ID_CARD[second]["scan"], REGULAR, 5, caption_width)
    first_lines = simpleSplit(ID_CARD[first]["scan"], BOLD, 5.5, caption_width)
    line_y = bottom
    sheet.c.setFont(REGULAR, 5)
    for line in reversed(second_lines):
        sheet.c.drawString(left, line_y, line)
        line_y += 5 * 1.15
    sheet.c.setFont(BOLD, 5.5)
    for line in reversed(first_lines):
        sheet.c.drawString(left, line_y, line)
        line_y += 5.5 * 1.15


def _sticker(sheet: _Sheet, card: CardPrint, x: float, y: float) -> None:
    w, h = STICKER[0] * mm, STICKER[1] * mm
    sheet.cut_box(x, y, w, h)
    qr = 30 * mm
    sheet.qr(card.url, x + (w - qr) / 2, y + h - 1.5 * mm - qr, qr)
    sheet.one_line(ID_CARD[card.lang]["help"], BOLD, 6.5, x + PAD, y + h - 1.5 * mm - qr, w - 2 * PAD)


def _tag(sheet: _Sheet, card: CardPrint, x: float, y: float) -> None:
    w, h = TAG[0] * mm, TAG[1] * mm
    first, second = _langs(card.lang)
    sheet.cut_box(x, y, w, h)
    qr = 24 * mm
    sheet.qr(card.url, x + PAD, y + (h - qr) / 2, qr)
    left = x + 2 * PAD + qr
    width = w - 3 * PAD - qr
    top = y + h - PAD
    top = sheet.one_line(ID_CARD[first]["help"], BOLD, 6, left, top, width)
    top = sheet.one_line(ID_CARD[second]["help"], REGULAR, 5, left, top, width) - 1 * mm
    top = sheet.one_line(card.shown_name, BOLD, 11, left, top, width) - 0.5 * mm
    if card.phones:
        name, phone = card.phones[0]
        sheet.one_line(phone, BOLD, 8, left, top, width)
        sheet.one_line(name, REGULAR, 6, left, top - 8 * 1.15, width)


def render_id_card(card: CardPrint) -> bytes:
    register_fonts()
    buffer = BytesIO()
    canvas = Canvas(buffer, pagesize=A4, pageCompression=1)
    canvas.setTitle("Эс")  # без имени: файл пересылают и печатают
    canvas.setAuthor("Эс")
    sheet = _Sheet(canvas)
    page_w, page_h = A4
    first, second = _langs(card.lang)
    width = page_w - 2 * MARGIN
    top = page_h - MARGIN
    top = sheet.lines(ID_CARD[first]["title"], BOLD, 14, MARGIN, top, width)
    top = sheet.lines(ID_CARD[second]["title"], REGULAR, 10, MARGIN, top, width) - 2 * mm
    for key in ("cut", "reissue"):
        top = sheet.lines(ID_CARD[first][key], REGULAR, 8, MARGIN, top, width)
        top = sheet.lines(ID_CARD[second][key], REGULAR, 7, MARGIN, top, width) - 1 * mm

    top -= GAP
    for column in range(2):
        _wallet(sheet, card, MARGIN + column * (WALLET[0] * mm + GAP), top - WALLET[1] * mm)
    top -= WALLET[1] * mm + GAP
    for column in range(2):
        _tag(sheet, card, MARGIN + column * (TAG[0] * mm + GAP), top - TAG[1] * mm)
    top -= TAG[1] * mm + GAP
    step = (width - STICKER[0] * mm) / (STICKERS_PER_ROW - 1)
    for _row in range(STICKER_ROWS):
        for column in range(STICKERS_PER_ROW):
            _sticker(sheet, card, MARGIN + column * step, top - STICKER[1] * mm)
        top -= STICKER[1] * mm + GAP

    canvas.showPage()
    canvas.save()
    return buffer.getvalue()
