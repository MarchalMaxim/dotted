"""Builds the fixtures for test/content. Run from anywhere: python3 make.py

Needs reportlab 4 or later. `invariant` keeps the files the same from run to run.
"""
import os

from reportlab.lib.pagesizes import A5
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

HERE = os.path.dirname(os.path.abspath(__file__))
VERA = os.path.join(os.path.dirname(pdfmetrics.__file__), '..', 'fonts', 'Vera.ttf')


def new(name, **options):
    return canvas.Canvas(os.path.join(HERE, name), pagesize=A5, invariant=1, **options)


def letter():
    """Two pages that share a letterhead form, with embedded and standard fonts, spacing and an inline image."""
    pdfmetrics.registerFont(TTFont('Vera', VERA))
    c = new('letter.pdf', pageCompression=1)
    c.beginForm('head')
    c.setFont('Times-Bold', 16)
    c.drawString(40, 550, 'Northwind Traders')
    c.setFont('Times-Roman', 9)
    c.drawString(40, 536, 'Harbour Street 12, Rotterdam')
    c.endForm()
    for n in (1, 2):
        c.doForm('head')
        text = c.beginText(40, 480)
        text.setFont('Vera', 11)
        text.setLeading(16)
        text.textLine('Dear Ms. Müller, your invoice %d is overdue.' % n)
        text.setFont('Helvetica', 11)
        text.setCharSpace(0.7)
        text.setWordSpace(3)
        text.textLines('Please transfer the amount of 1,250 euros\nto account NL02 ABNA 0123 4567 89 today.')
        text.setHorizScale(80)
        text.textLine('Squeezed words keep their distance too.')
        text.setHorizScale(100)
        text.setCharSpace(0)
        text.setWordSpace(0)
        text.setTextRenderMode(3)
        text.textLine('This layer cannot be seen.')
        text.setTextRenderMode(0)
        text.setRise(4)
        text.textLine('Raised words.')
        c.drawText(text)
        c.saveState()
        c.translate(300, 100)
        c.rotate(30)
        c.setFont('Courier', 10)
        c.drawCentredString(0, 0, 'Turned and centred words')
        c.restoreState()
        c.drawInlineImage(gradient(), 40, 60, 60, 60)
        c.setFont('Helvetica-Oblique', 10)
        c.drawString(40, 40, 'Below the picture')
        c.showPage()
    c.save()


def gradient():
    from PIL import Image
    image = Image.new('RGB', (16, 16))
    image.putdata([(x * 16, y * 16, 128) for y in range(16) for x in range(16)])
    return image


def japanese():
    """A font that is not embedded and uses a predefined CMap, which the module does not know."""
    pdfmetrics.registerFont(UnicodeCIDFont('HeiseiMin-W3'))
    c = new('japanese.pdf')
    c.setFont('HeiseiMin-W3', 14)
    c.drawString(40, 500, '日本語の文章です。')
    c.setFont('Helvetica', 14)
    c.drawString(40, 470, 'Plain words below')
    c.save()


letter()
japanese()
