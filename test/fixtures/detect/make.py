#!/usr/bin/env python3
"""Draws flat forms (and pages that are not forms) with known blanks, for test/detect.

Writes one <name>.pgm.gz (144 dpi, 8-bit grey) and one <name>.json per page:
  {"texts": [TextBox...], "blanks": [{"kind", "rect", "cells"?}...]}
Scans are not stored: the tests degrade the clean pictures themselves.

Needs reportlab, poppler (pdftoppm, pdftotext) and the Liberation and DejaVu fonts.
Run:  python3 make.py [name ...]
"""
import gzip, html, json, os, re, subprocess, sys, tempfile
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.lib.colors import HexColor, black, white

HERE = os.path.dirname(os.path.abspath(__file__))
LIB = '/usr/share/fonts/truetype/liberation/Liberation'
for name, file in [('S', LIB + 'Sans-Regular.ttf'), ('SB', LIB + 'Sans-Bold.ttf'), ('SI', LIB + 'Sans-Italic.ttf'),
                   ('T', LIB + 'Serif-Regular.ttf'), ('TB', LIB + 'Serif-Bold.ttf'), ('M', LIB + 'Mono-Regular.ttf'),
                   ('D', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf')]:
    pdfmetrics.registerFont(TTFont(name, file))

LOREM = ('The committee met on Tuesday to discuss the plans for the coming year and agreed that the work on the northern '
         'path should go ahead as soon as the ground is dry enough. Members who had walked the route in autumn described '
         'the condition of the bridge and the two gates, and several offered to help with the repairs. The treasurer '
         'explained the accounts and answered questions about the cost of materials, which has risen since the last report. '
         'It was noted that the parish council would be asked for a contribution, and that a letter had already been sent. '
         'Other business included the summer programme, the newsletter and the question of parking near the old mill. ').split()


class Page:
    """A page with y pointing down, like the app's view space."""
    def __init__(self, path, w=595, h=842):
        self.w, self.h, self.blanks = w, h, []
        self.c = canvas.Canvas(path, pagesize=(w, h))

    # drawing
    def text(self, x, y, s, size=10, font='S', color=black):
        self.c.setFillColor(color); self.c.setFont(font, size); self.c.drawString(x, self.h - y, s)
        return x + pdfmetrics.stringWidth(s, font, size)
    def right(self, x, y, s, size=10, font='S', color=black):
        return self.text(x - pdfmetrics.stringWidth(s, font, size), y, s, size, font, color)
    def centre(self, x, y, s, size=10, font='S', color=black):
        return self.text(x - pdfmetrics.stringWidth(s, font, size) / 2, y, s, size, font, color)
    def rule(self, x0, y0, x1, y1, width=0.7, color=black, dash=None):
        c = self.c; c.setStrokeColor(color); c.setLineWidth(width)
        c.setDash(*(dash or ([],))); c.line(x0, self.h - y0, x1, self.h - y1); c.setDash()
    def rect(self, x, y, w, h, width=0.7, color=black, fill=None, r=0):
        c = self.c
        if color: c.setStrokeColor(color); c.setLineWidth(width)
        if fill: c.setFillColor(fill)
        args = dict(stroke=1 if color else 0, fill=1 if fill else 0)
        if r: c.roundRect(x, self.h - y - h, w, h, r, **args)
        else: c.rect(x, self.h - y - h, w, h, **args)
    def circle(self, x, y, r, width=0.8, color=black, fill=None):
        c = self.c; c.setStrokeColor(color); c.setLineWidth(width)
        if fill: c.setFillColor(fill)
        c.circle(x, self.h - y, r, stroke=1, fill=1 if fill else 0)
    def para(self, x, y, w, words, size=10, font='S', lead=1.3):
        line = ''
        for word in words:
            if pdfmetrics.stringWidth(line + word, font, size) > w:
                self.text(x, y, line.rstrip(), size, font); y += size * lead; line = ''
            line += word + ' '
        self.text(x, y, line.rstrip(), size, font)
        return y + size * lead

    # drawing with a blank
    def blank(self, kind, x, y, w, h, **more):
        self.blanks.append(dict(kind=kind, rect=dict(x=round(x, 2), y=round(y, 2), w=round(w, 2), h=round(h, 2)), **more))
    def line(self, x0, x1, y, width=0.7, color=black, dash=None, room=13):
        self.rule(x0, y, x1, y, width, color, dash); self.blank('line', x0, y - room, x1 - x0, room)
    def under(self, x, y, n, size=10, font='S', ch='_', room=13):
        """n underscores (or dots) typed as text; returns where they end."""
        e = self.text(x, y, ch * n, size, font); self.blank('line', x, y + 1.5 - room, e - x, room); return e
    def check(self, x, y, s=9, width=0.8, color=black, r=0):
        self.rect(x, y, s, s, width, color, r=r); self.blank('check', x, y, s, s)
    def radio(self, x, y, r=4.5, width=0.8, color=black):
        self.circle(x, y, r, width, color); self.blank('check', x - r, y - r, 2 * r, 2 * r)
    def box(self, x, y, w, h, width=0.7, color=black, fill=None, r=0):
        self.rect(x, y, w, h, width, color, fill, r); self.blank('box', x, y, w, h)
    def cell(self, x, y, w, h, label, size=6.5, color=black, width=0.7):
        """A cell with its label in the top left corner."""
        self.rect(x, y, w, h, width, color); self.text(x + 3, y + size + 2, label, size)
        self.blank('box', x, y + size + 4, w, h - size - 4)
    def comb(self, x, y, n, cw=14, ch=17, width=0.7, color=black):
        for i in range(n): self.rect(x + i * cw, y, cw, ch, width, color)
        self.blank('comb', x, y, n * cw, ch, cells=n)


def underscores(p):
    p.text(50, 60, 'Registration form', 18, 'TB')
    y = 100
    for label in ['Name:', 'Address:', 'City:', 'Phone number:', 'E-mail:']:
        e = p.text(50, y, label + ' ', 11, 'T'); p.under(e, y, 40 if len(label) < 9 else 30, 11, 'T'); y += 24
    for a, b in [('First name', 'Last name'), ('Date of birth', 'Nationality'), ('Passport no.', 'Expires')]:
        e = p.text(50, y, a + ' ', 11, 'T'); p.under(e, y, 24, 11, 'T')
        e = p.text(300, y, b + ' ', 11, 'T'); p.under(e, y, 26, 11, 'T'); y += 24
    y += 12
    p.text(50, y, 'I am travelling with', 11, 'T'); e = p.under(145, y, 8, 11, 'T'); p.text(e + 3, y, 'adults and', 11, 'T')
    e = p.under(e + 56, y, 8, 11, 'T'); p.text(e + 3, y, 'children.', 11, 'T'); y += 30
    p.text(50, y, 'Reason for your visit:', 11, 'T'); y += 22
    for _ in range(4): p.under(50, y, 85, 11, 'T'); y += 21
    y += 10
    p.para(50, y, 495, LOREM[:60], 10, 'T'); y += 70
    e = p.text(50, y, 'Date: ', 11, 'T')
    for i, n in enumerate([3, 3, 6]):
        e = p.under(e, y, n, 11, 'T')
        if i < 2: e = p.text(e + 1, y, '/', 11, 'T') + 1
    p.under(300, y, 40, 11, 'T'); p.text(350, y + 13, '(signature)', 9, 'T')
    p.centre(297, 810, 'Page 1 of 1', 8, 'T')


def rules(p):
    p.text(50, 58, 'Volunteer application', 20, 'SB')
    p.rule(50, 68, 545, 68, 1.5)
    p.para(50, 86, 495, LOREM[:45], 9.5)
    grey, y = HexColor('#777777'), 150
    for row in [[('First name', 50, 285), ('Last name', 300, 545)], [('Address', 50, 545)], [('Town', 50, 285), ('Postcode', 300, 545)],
                [('Email', 50, 545)], [('Telephone', 50, 285), ('Mobile', 300, 545)]]:
        for label, x0, x1 in row:
            p.text(x0, y, label, 10.5); p.line(x0 + 62, x1, y + 2, 0.7, grey, room=15)
        y += 28
    p.text(50, y + 14, 'Tell us about your experience', 12, 'SB'); y += 42
    for _ in range(5): p.line(50, 545, y, 0.6); y += 22
    y += 8
    for q in ['Have you volunteered before?', 'Do you hold a driving licence?']:
        p.text(50, y, q, 10.5)
        for x, a in [(250, 'Yes'), (310, 'No')]: p.check(x, y - 8.5, 10); p.text(x + 15, y, a, 10.5)
        y += 24
    y += 50
    for x0, x1, cap in [(50, 300, 'Signature'), (340, 545, 'Date')]:
        p.line(x0, x1, y, 0.7); p.text(x0, y + 11, cap, 8)
    y += 60
    p.line(50, 300, y, 0.7); p.centre(175, y + 11, 'Parent or guardian if under 18', 8)
    p.line(340, 545, y, 0.7); p.centre(442, y + 11, 'Date', 8)


def leaders(p):
    p.centre(297, 60, 'ANMELDUNG', 18, 'SB')
    y = 110
    for label in ['Name', 'Vorname', 'Straße und Hausnummer', 'PLZ, Ort', 'Geburtsdatum']:
        e = p.text(50, y, label + ' ', 10)
        n = int((540 - e) / pdfmetrics.stringWidth('.', 'S', 10)); p.under(e, y, n, 10, ch='.'); y += 25
    for a, b in [('Telefon', 'E-Mail'), ('Beruf', 'Staatsangehörigkeit')]:
        for x, l in [(50, a), (300, b)]:
            e = p.text(x, y, l + ' ', 10); n = int((x + 235 - e) / pdfmetrics.stringWidth('.', 'S', 10)); p.under(e, y, n, 10, ch='.')
        y += 25
    y += 15
    p.text(50, y, 'Bemerkungen', 11, 'SB'); y += 26
    for _ in range(4): p.line(50, 545, y, 0.8, dash=([1, 2],)); y += 22
    y += 10
    for label in ['Kontoinhaber', 'IBAN', 'Bank']:
        p.text(50, y, label, 10); p.line(130, 545, y + 1, 0.8, dash=([3, 2.5],)); y += 25
    y += 50
    p.line(50, 250, y, 0.8, dash=([1, 1.5],)); p.text(50, y + 11, 'Ort, Datum', 8)
    p.line(300, 545, y, 0.8, dash=([1, 1.5],)); p.text(300, y + 11, 'Unterschrift', 8)


def table(p):
    p.text(50, 50, 'Form 27-B', 9, 'SB'); p.centre(297, 54, 'APPLICATION FOR A PERMIT', 15, 'SB'); p.right(545, 50, 'Ministry of Works', 8)
    p.rect(50, 70, 495, 15, 0.7, fill=HexColor('#222222')); p.text(54, 81, 'PART 1  APPLICANT', 9, 'SB', white)
    y = 85
    for row in [[('1. Surname', 250), ('2. Given names', 245)], [('3. Date of birth (dd/mm/yyyy)', 150), ('4. Place of birth', 200), ('5. Sex', 145)],
                [('6. Street address', 495)], [('7. City', 200), ('8. State', 95), ('9. Postal code', 90), ('10. Country', 110)],
                [('11. Telephone', 165), ('12. Mobile', 165), ('13. E-mail', 165)]]:
        x = 50
        for label, w in row: p.cell(x, y, w, 30, label); x += w
        y += 30
    p.rect(50, y, 495, 15, 0.7, fill=HexColor('#dddddd')); p.text(54, y + 11, 'PART 2  DETAILS OF THE WORK', 9, 'SB'); y += 15
    p.cell(50, y, 495, 90, '14. Describe the work you are planning, with dates'); y += 90
    for label in ['15. Estimated cost', '16. Name of contractor', '17. Licence number', '18. Previous permits']:
        p.rect(50, y, 190, 20); p.text(54, y + 13, label, 9); p.box(240, y, 305, 20); y += 20
    y += 20
    heads, xs = ['Item', 'Quantity', 'Unit', 'Remarks'], [50, 230, 310, 380, 545]
    for i, h in enumerate(heads): p.rect(xs[i], y, xs[i + 1] - xs[i], 18); p.centre((xs[i] + xs[i + 1]) / 2, y + 12, h, 9, 'SB')
    y += 18
    for _ in range(6):
        for i in range(4): p.box(xs[i], y, xs[i + 1] - xs[i], 18)
        y += 18
    y += 18
    p.para(50, y, 495, LOREM[:40], 8.5); y += 40
    p.cell(50, y, 300, 44, '19. Signature of applicant'); p.cell(350, y, 195, 44, '20. Date')


def checks(p):
    p.text(50, 58, 'Health questionnaire', 17, 'SB'); y = 95
    for q in ['Asthma or other lung problems', 'Diabetes', 'High blood pressure', 'Allergies to food or medicine', 'Operations in the past year']:
        p.text(50, y, q, 10.5); p.check(330, y - 8, 9); p.text(343, y, 'Yes', 10.5); p.check(400, y - 8, 9); p.text(413, y, 'No', 10.5); y += 21
    y += 14; p.text(50, y, 'Which days suit you? Tick all that apply.', 11, 'SB'); y += 22
    for i, d in enumerate(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']):
        x, yy = 50 + (i % 3) * 160, y + (i // 3) * 22; p.check(x, yy - 9, 11, 0.7, r=2); p.text(x + 17, yy, d, 10.5)
    y += 58; p.text(50, y, 'How did you hear about us?', 11, 'SB'); y += 22
    for i, d in enumerate(['From a friend', 'Online', 'Doctor', 'Other']): p.radio(56 + i * 120, y - 4, 5); p.text(66 + i * 120, y, d, 10.5)
    y += 34; p.text(50, y, 'Odd or Open? Oslo, Ohio and O. Do not tick these letters: O D Q 0 o', 10.5); y += 26
    for d in ['I agree to the terms', 'I would like the newsletter', 'Contact me by post']:
        p.text(50, y, '\u2610', 13, 'D'); w = pdfmetrics.stringWidth('\u2610', 'D', 13)
        p.blank('check', 50 + w * .12, y - 9.6, w * .76, 10); p.text(66, y, d, 10.5); y += 22
    y += 14
    xs = [50, 250, 324, 398, 472, 545]
    for i, h in enumerate(['', 'Never', 'Rarely', 'Often', 'Always']): p.rect(xs[i], y, xs[i + 1] - xs[i], 18); p.centre((xs[i] + xs[i + 1]) / 2, y + 12, h, 9, 'SB')
    y += 18
    for q in ['I sleep well', 'I feel tired during the day', 'I take regular exercise', 'I eat breakfast']:
        p.rect(xs[0], y, 200, 20); p.text(54, y + 13, q, 9.5)
        for i in range(1, 5): p.rect(xs[i], y, xs[i + 1] - xs[i], 20); p.check((xs[i] + xs[i + 1]) / 2 - 4.5, y + 5.5, 9)
        y += 20
    y += 40; p.text(50, y, 'Doctor', 10.5); p.line(100, 290, y + 2); p.text(310, y, 'Phone', 10.5); p.line(350, 545, y + 2)


def combs(p):
    p.text(50, 58, 'Direct debit mandate', 17, 'SB')
    p.para(50, 78, 495, LOREM[:30], 9.5); y = 125
    p.text(50, y + 12, 'Account number', 10); p.comb(160, y, 8); y += 34
    p.text(50, y + 12, 'Sort code', 10)
    for g in range(3): p.comb(160 + g * 58, y, 3, 16)
    y += 34
    p.text(50, y + 12, 'IBAN', 10); p.comb(160, y, 22, 17, 20, 0.6, HexColor('#888888')); y += 40
    p.text(50, y + 12, 'Date of birth', 10); p.comb(160, y, 8, 18, 18); p.text(312, y + 12, 'DDMMYYYY', 7.5); y += 38
    p.text(50, y + 12, 'Reference', 10)
    for i in range(10): p.rect(160 + i * 19, y, 15, 17)
    p.blank('comb', 160, y, 9 * 19 + 15, 17, cells=10); y += 42
    p.text(50, y, 'Membership no.', 10); p.rule(160, y + 2, 160 + 9 * 16, y + 2, 0.8)
    for i in range(10): p.rule(160 + i * 16, y + 2, 160 + i * 16, y - 4, 0.8)
    p.blank('comb', 160, y - 12, 9 * 16, 14, cells=9); y += 34
    p.text(50, y, 'Tax number', 10); p.rule(160, y + 2, 160 + 11 * 15, y + 2, 0.6)
    for i in range(12): p.rule(160 + i * 15, y + 2, 160 + i * 15, y - 13, 0.6)
    p.blank('comb', 160, y - 13, 11 * 15, 15, cells=11); y += 40
    p.text(50, y, 'Name of bank', 10); p.line(160, 545, y + 2); y += 60
    p.line(50, 280, y); p.text(50, y + 11, 'Signature', 8)


def shaded(p):
    p.text(50, 58, 'Online order, printed copy', 17, 'SB'); y = 100
    tint = HexColor('#e3ecf7')
    for a, b in [('First name', 'Last name'), ('Street', 'Number'), ('City', 'Postal code')]:
        for x, l in [(50, a), (305, b)]: p.text(x, y, l, 9); p.box(x, y + 5, 240, 20, color=None, fill=tint)
        y += 46
    p.text(50, y, 'Message', 9); p.box(50, y + 5, 495, 70, color=None, fill=HexColor('#eeeeee')); y += 100
    p.rect(40, y, 515, 150, color=None, fill=HexColor('#dfe6dc'), r=0); y += 22
    for l in ['Company', 'Department', 'Cost centre', 'Approved by']:
        p.text(55, y + 12, l, 10); p.box(150, y, 380, 18, color=None, fill=white); y += 31
    y += 24
    for l in ['Email', 'Phone']:
        p.text(50, y + 14, l, 10); p.box(150, y, 300, 22, 0.8, HexColor('#aab2bd'), r=5); y += 34
    p.text(50, y + 14, 'Notes', 10); p.box(150, y, 395, 80, 0.8, HexColor('#aab2bd'), r=6); y += 100
    p.check(50, y, 11, 0.8, HexColor('#8a94a3'), r=3); p.text(68, y + 9, 'Send me a confirmation', 10); y += 26
    p.rect(50, y, 110, 24, color=None, fill=HexColor('#1f5fbf'), r=4); p.centre(105, y + 16, 'Submit', 11, 'SB', white)


def hairlines(p):
    grey = HexColor('#bbbbbb'); p.text(50, 58, 'Patient record', 17, 'S', HexColor('#444444')); y = 100
    for a, b in [('Family name', 'Given name'), ('Date of birth', 'Insurance'), ('Address', 'Town')]:
        for x, l in [(50, a), (305, b)]: p.text(x, y, l, 9, 'S', HexColor('#666666')); p.line(x + 65, x + 240, y + 2, 0.5, grey, room=14)
        y += 26
    y += 12
    for row in [[('Doctor', 250), ('Hospital', 245)], [('Admitted', 165), ('Discharged', 165), ('Ward', 165)], [('Next of kin', 495)]]:
        x = 50
        for l, w in row: p.cell(x, y, w, 32, l, 7, grey, 0.5); x += w
        y += 32
    y += 24
    xs = [50, 150, 330, 430, 545]
    for i, h in enumerate(['Date', 'Medicine', 'Dose', 'Given by']): p.rect(xs[i], y, xs[i + 1] - xs[i], 18, 0.5, grey); p.text(xs[i] + 4, y + 12, h, 8.5, 'SB')
    y += 18
    for _ in range(8):
        for i in range(4): p.box(xs[i], y, xs[i + 1] - xs[i], 19, 0.5, grey)
        y += 19
    y += 28
    for i, l in enumerate(['Fasting', 'Diabetic', 'Allergies', 'None']): p.check(50 + i * 110, y - 8, 9, 0.5, HexColor('#999999')); p.text(64 + i * 110, y, l, 9.5)
    y += 70; p.line(50, 260, y, 0.5, grey); p.text(50, y + 10, 'Nurse', 7.5); p.line(300, 545, y, 0.5, grey); p.text(300, y + 10, 'Date and time', 7.5)


def dense(p):
    p.centre(306, 40, 'EMPLOYMENT APPLICATION', 13, 'SB'); p.centre(306, 52, 'Please print clearly. We are an equal opportunity employer.', 7.5)
    y = 74
    def pair(items, y, size=8):
        for l, x0, x1 in items:
            e = p.text(x0, y, l + ' ', size); p.line(e + 1, x1, y + 1.5, 0.5, room=11)
    pair([('Last name', 40, 220), ('First', 226, 390), ('Middle', 396, 572)], y); y += 17
    pair([('Address', 40, 300), ('City', 306, 430), ('State', 436, 490), ('ZIP', 496, 572)], y); y += 17
    pair([('Phone', 40, 180), ('Cell', 186, 320), ('Email', 326, 572)], y); y += 17
    pair([('Position applied for', 40, 300), ('Salary expected', 306, 450), ('Start date', 456, 572)], y); y += 20
    for q in ['Are you at least 18 years old?', 'Are you authorised to work here?', 'Have you worked for us before?']:
        p.text(40, y, q, 8); p.check(200, y - 6.5, 7.5, 0.6); p.text(211, y, 'Yes', 8); p.check(240, y - 6.5, 7.5, 0.6); p.text(251, y, 'No', 8)
        pair([('If no, explain', 290, 572)], y); y += 15
    for part in range(3):
        y += 6; p.rect(40, y, 532, 12, color=None, fill=HexColor('#333333')); p.text(44, y + 9, 'EMPLOYER %d' % (part + 1), 8, 'SB', white); y += 12
        for row in [[('Company', 200), ('Telephone', 120), ('Dates employed', 212)], [('Address', 320), ('Supervisor', 212)], [('Job title', 200), ('Starting pay', 120), ('Final pay', 120), ('Hours', 92)], [('Reason for leaving', 532)]]:
            x = 40
            for l, w in row: p.cell(x, y, w, 22, l, 6, width=0.5); x += w
            y += 22
    y += 14; xs = [40, 170, 330, 400, 460, 572]
    for i, h in enumerate(['School', 'Name and location', 'Years', 'Degree', 'Subjects']): p.rect(xs[i], y, xs[i + 1] - xs[i], 14, 0.5, fill=HexColor('#e6e6e6')); p.text(xs[i] + 3, y + 10, h, 7.5, 'SB')
    y += 14
    for s in ['High school', 'College', 'Other']:
        p.rect(xs[0], y, 130, 17, 0.5); p.text(43, y + 11, s, 8)
        for i in range(1, 5): p.box(xs[i], y, xs[i + 1] - xs[i], 17, 0.5)
        y += 17
    y += 16; y = p.para(40, y, 532, LOREM[:70], 7.5); y += 26
    p.line(40, 330, y, 0.6); p.text(40, y + 9, 'Applicant signature', 7); p.line(380, 572, y, 0.6); p.text(380, y + 9, 'Date', 7)


def contract(p):
    p.centre(297, 70, 'RENTAL AGREEMENT', 16, 'TB'); y = 120
    def flow(parts, y, size=11.5):
        x = 60
        for s in parts:
            if isinstance(s, int): x = p.under(x, y, s, size, 'T', room=15) + 3
            else: x = p.text(x, y, s, size, 'T') + 3
    flow(['This agreement is made on the', 6, 'day of', 18, ', 20', 4, 'between'], y); y += 24
    flow([38, '(the landlord) and'], y); y += 24
    flow([38, '(the tenant) for the property at'], y); y += 24
    flow([80], y); y += 34
    y = p.para(60, y, 475, LOREM[:75], 11.5, 'T', 1.4) + 12
    flow(['The rent is $', 14, 'per month, due on the', 6, 'day of each month.'], y); y += 26
    flow(['A deposit of $', 14, 'is payable on signing.'], y); y += 30
    y = p.para(60, y, 475, LOREM[30:100], 11.5, 'T', 1.4) + 50
    for a, b in [('Landlord', 'Tenant'), ('Date', 'Date')]:
        for x, l in [(60, a), (320, b)]: e = p.text(x, y, l + ': ', 11.5, 'T'); p.line(e, x + 215, y + 1.5, 0.6, room=15)
        y += 40


def history(p):
    """Labels in a column of their own, boxes beside them, a table with a few rows filled in as an example."""
    p.text(50, 58, 'Expense claim', 18, 'SB'); y = 90
    for l in ['Employee', 'Department', 'Purpose of trip']:
        p.right(170, y + 14, l, 10); p.box(180, y, 365, 20, 0.6, HexColor('#999999')); y += 28
    p.right(170, y + 14, 'Period', 10); p.box(180, y, 130, 20, 0.6, HexColor('#999999')); p.text(320, y + 14, 'to', 10); p.box(340, y, 130, 20, 0.6, HexColor('#999999')); y += 44
    xs = [50, 120, 340, 440, 545]
    for i, h in enumerate(['Date', 'Description', 'Receipt no.', 'Amount']): p.rect(xs[i], y, xs[i + 1] - xs[i], 20, 0.8, fill=HexColor('#d9e2f0')); p.text(xs[i] + 5, y + 14, h, 9.5, 'SB')
    y += 20
    for r in range(11):
        for i in range(4):
            if r == 0: p.rect(xs[i], y, xs[i + 1] - xs[i], 20); p.text(xs[i] + 5, y + 14, ['01/02/24', 'Train to Leeds', '1', '34.50'][i], 9.5, 'SI', HexColor('#555555'))
            else: p.box(xs[i], y, xs[i + 1] - xs[i], 20)
        y += 20
    p.right(430, y + 14, 'Total', 10, 'SB'); p.box(440, y, 105, 20, 1.2); y += 50
    p.text(50, y, 'Comments', 10, 'SB'); p.box(50, y + 6, 495, 70, 0.6); y += 130
    p.text(50, y, 'Signed', 10); p.line(90, 300, y + 2); p.text(330, y, 'Date', 10); p.line(360, 545, y + 2)


def sample(p):
    """The form that ships with the app."""
    grey = HexColor('#777777'); p.text(50, 66, 'Millbrook Library', 20, 'SB'); p.text(50, 84, 'Membership form. Please use one form for each person.', 10, 'S', HexColor('#666666'))
    p.text(50, 122, 'About you', 13, 'SB')
    for y, row in [(156, [('First name', 50, 110, 290), ('Last name', 305, 362, 545)]), (186, [('Address', 50, 110, 545)]), (216, [('Town', 50, 110, 290), ('Postcode', 305, 362, 545)]), (246, [('Email', 50, 110, 545)])]:
        for label, x, x0, x1 in row: p.text(x, y - 2, label, 11); p.line(x0, x1, y, 0.7, grey, room=15)
    p.text(50, 282, 'Date of birth', 11); p.comb(122, 266, 8, 20, 22, 0.8, grey); p.text(292, 282, 'DDMMYYYY', 9, 'S', HexColor('#888888'))
    p.text(50, 324, 'Your membership', 13, 'SB')
    for x, l in [(50, 'Adult'), (150, 'Under 18'), (270, 'Family'), (380, 'Student')]: p.check(x, 342, 11, 0.8, grey); p.text(x + 18, 351, l, 11)
    p.text(50, 380, 'Have you been a member before?', 11)
    for x, l in [(255.5, 'Yes'), (315.5, 'No')]: p.radio(x, 376, 5.5, 0.8, grey); p.text(x + 12, 380, l, 11)
    p.cell(50, 398, 247, 38, 'Phone', 8, grey); p.cell(297, 398, 248, 38, 'Emergency contact', 8, grey)
    p.text(50, 470, 'What do you like to read?', 13, 'SB'); p.box(50, 482, 495, 84, 0.8, grey)
    p.text(50, 604, 'I agree to look after what I borrow and to bring it back on time.', 11)
    p.line(50, 310, 664, 0.8, grey, room=15); p.text(50, 676, 'Signature', 9); p.line(350, 545, 664, 0.8, grey, room=15); p.text(350, 676, 'Date', 9)


# Pages that ask for nothing.

def article(p):
    p.text(50, 34, 'Path Society Journal', 8, 'SI'); p.right(545, 34, 'Vol. 12, No. 3', 8); p.rule(50, 40, 545, 40, 0.5)
    p.text(50, 76, 'Restoring the northern path', 20, 'TB'); p.rule(50, 86, 545, 86, 1); y = 106
    for x in (50, 306):
        yy = y
        for k, h in enumerate(['Background', 'Method', 'Results', 'Outlook']):
            p.text(x, yy, h, 11.5, 'TB'); p.rule(x, yy + 3, x + 239, yy + 3, 0.4, HexColor('#999999'))
            yy = p.para(x, yy + 18, 239, LOREM[k * 7:] + LOREM[:5], 9.5, 'T') + 8
    p.rule(50, 748, 190, 748, 0.5); p.text(50, 760, '1 Figures from the annual report of the society, see', 8, 'T'); e = p.text(225, 760, 'www.example.org/report', 8, 'T', HexColor('#1a4fb0'))
    p.rule(225, 761.5, e, 761.5, 0.4, HexColor('#1a4fb0')); p.rule(50, 806, 545, 806, 0.5); p.centre(297, 818, '14', 8)


def invoice(p):
    p.rect(0, 0, 595, 70, color=None, fill=HexColor('#24435c')); p.text(50, 44, 'Hollis & Orr Ltd', 20, 'SB', white)
    p.text(50, 110, 'Invoice 2024-0117', 15, 'SB')
    for i, s in enumerate(['Bill to', 'Quarry Road Dental', '18 Quarry Road', 'Dorking RH4 2OD']): p.text(50, 138 + i * 13, s, 9.5, 'SB' if not i else 'S')
    for i, (a, b) in enumerate([('Date', '17 January 2024'), ('Due', '16 February 2024'), ('Order', 'QD-0042')]): p.text(360, 138 + i * 13, a, 9.5); p.right(545, 138 + i * 13, b, 9.5)
    y, xs = 215, [50, 290, 360, 450, 545]
    p.rect(50, y, 495, 20, 0.6, fill=HexColor('#e8edf2'))
    for i, h in enumerate(['Description', 'Quantity', 'Unit price', 'Total']): (p.text if not i else p.right)(xs[i] + 5 if not i else xs[i + 1] - 5, y + 14, h, 9.5, 'SB')
    y += 20
    for r in [('Cleaning of premises, evening', '4', '62.00', '248.00'), ('Window cleaning', '1', '85.00', '85.00'), ('Supplies', '1', '31.40', '31.40'), ('Call-out, weekend', '2', '90.00', '180.00'), ('Waste collection', '3', '18.50', '55.50')]:
        for i, v in enumerate(r): p.rect(xs[i], y, xs[i + 1] - xs[i], 18, 0.5, HexColor('#aaaaaa')); (p.text if not i else p.right)(xs[i] + 5 if not i else xs[i + 1] - 5, y + 12.5, v, 9.5)
        y += 18
    for a, b in [('Subtotal', '599.90'), ('VAT 20%', '119.98'), ('Total due', '719.88')]: p.right(440, y + 15, a, 9.5, 'SB'); p.right(540, y + 15, b, 9.5); p.rule(360, y + 20, 545, y + 20, 0.5); y += 20
    p.text(50, y + 40, 'Payment', 11, 'SB'); p.para(50, y + 56, 495, LOREM[:36], 9.5)
    p.rule(50, 790, 545, 790, 0.5); p.centre(297, 804, 'Hollis & Orr Ltd, 4 Bridge Street, Reigate. Registered in England 0123456', 7.5)


def letter(p):
    p.right(535, 60, 'Oakfield Primary School', 13, 'TB'); p.right(535, 74, '2 Orchard Lane, Otley', 9, 'T'); p.rule(60, 84, 535, 84, 0.8, HexColor('#8a1c1c')); y = 130
    p.text(60, y, 'Dear Parents,', 11.5, 'T'); y += 26
    for k in range(4): y = p.para(60, y, 475, LOREM[k * 9:k * 9 + 72], 11.5, 'T', 1.4) + 9
    e = p.text(60, y, 'Read more at ', 11.5, 'T'); f = p.text(e, y, 'www.example.org/oakfield/open-day', 11.5, 'T'); p.rule(e, y + 1.8, f, y + 1.8, 0.6); y += 40
    p.text(60, y, 'Yours sincerely,', 11.5, 'T'); p.text(60, y + 50, 'Dorothy O. Quill', 11.5, 'T'); p.text(60, y + 64, 'Headteacher', 11.5, 'T')


def slide(p):
    p.rect(0, 0, 720, 12, color=None, fill=HexColor('#e07a1f')); p.text(40, 60, 'Visitors doubled in two years', 28, 'SB')
    grid = HexColor('#cccccc'); x0, x1, base = 90, 440, 330
    for i in range(6):
        y = base - i * 42; p.rule(x0, y, x1, y, 0.6, grid if i else black); p.right(x0 - 6, y + 3.5, '%d,000' % (i * 10), 10)
    for i, v in enumerate([14, 19, 22, 31, 40, 44]):
        x = x0 + 16 + i * 57; p.rect(x, base - v * 4.2, 36, v * 4.2, color=None, fill=HexColor('#3b6ea5')); p.centre(x + 18, base + 14, 'Q%d' % (i % 4 + 1), 10)
    for i, s in enumerate(['Opening hours extended', 'New path from the station', 'Free entry on Mondays', 'Oldest site in Ohio']): p.circle(478, 126 + i * 40, 3, fill=black); p.text(490, 130 + i * 40, s, 15)
    for i, (n, col) in enumerate([('Visitors', '#3b6ea5'), ('Target', '#e07a1f')]): p.rect(110 + i * 90, 365, 9, 9, color=None, fill=HexColor(col)); p.text(124 + i * 90, 373, n, 10)
    p.text(40, 392, 'Annual review', 9); p.right(680, 392, '7', 9)


def contents(p):
    p.text(60, 70, 'Contents', 20, 'SB'); y = 110
    for i, t in enumerate(['Introduction', 'Getting started', 'Installation', 'First steps', 'Settings', 'Accounts and passwords', 'Sharing', 'Printing', 'Problems and answers', 'Index']):
        e = p.text(60 + (i % 3 > 0) * 16, y, '%d  %s ' % (i + 1, t), 11); n = int((515 - e) / pdfmetrics.stringWidth('.', 'S', 11))
        p.right(530, y, '.' * n + ' %d' % (3 + i * 7), 11); y += 20
    y += 30; p.text(60, y, 'Conventions', 14, 'SB'); y = p.para(60, y + 20, 475, LOREM[:80], 11) + 10
    for s in ['open --all  # show everything', 'close --force']: p.rect(60, y, 475, 22, color=None, fill=HexColor('#f0f0f0')); p.text(68, y + 15, s, 10, 'M'); y += 30


def resume(p):
    p.centre(306, 60, 'Olive Doe', 22, 'TB'); p.centre(306, 76, '12 Oak Road, Dover  |  olive@example.org  |  020 7946 0000', 9.5, 'T'); y = 110
    for h in ['EXPERIENCE', 'EDUCATION', 'SKILLS', 'INTERESTS']:
        p.text(60, y, h, 11, 'TB'); p.rule(60, y + 3.5, 552, y + 3.5, 0.6); y += 18
        for k in range(2 if h in ('EXPERIENCE', 'EDUCATION') else 1):
            p.text(60, y, 'Project officer, Dales Trust', 10.5, 'TB'); p.right(552, y, '2019 to 2023', 10.5, 'T'); y = p.para(72, y + 14, 480, LOREM[k * 11:k * 11 + 40], 10, 'T') + 6
        y += 8


def statement(p):
    """A table with horizontal rules only, and one with a full grid."""
    p.text(50, 60, 'Account statement', 16, 'SB'); p.text(50, 78, 'October 2024', 10); y = 110
    for x, h in [(50, 'Date'), (120, 'Details')]: p.text(x, y, h, 9.5, 'SB')
    for x, h in [(400, 'Out'), (470, 'In'), (545, 'Balance')]: p.right(x, y, h, 9.5, 'SB')
    p.rule(50, y + 4, 545, y + 4, 1); bal = 1840.22
    for i in range(14):
        y += 17; out = i % 3 != 2; v = 12.5 + i * 7.35; bal += -v if out else v * 9
        p.text(50, y, '%02d Oct' % (i * 2 + 1), 9.5); p.text(120, y, ['Card payment', 'Direct debit', 'Transfer received'][i % 3] + ' %d' % (4400 + i * 37), 9.5)
        p.right(400 if out else 470, y, '%.2f' % (v if out else v * 9), 9.5); p.right(545, y, '%.2f' % bal, 9.5); p.rule(50, y + 4.5, 545, y + 4.5, 0.4, HexColor('#bbbbbb'))
    y += 50; p.text(50, y, 'Interest rates', 12, 'SB'); y += 10; xs = [50, 200, 315, 430, 545]
    for r in [('Account', 'From', 'Gross', 'AER'), ('Everyday', '1 May', '0.10%', '0.10%'), ('Saver', '1 June', '2.45%', '2.48%'), ('Fixed one year', '1 June', '4.10%', '4.10%'), ('Fixed two years', '9 July', '4.35%', '4.35%')]:
        for i, v in enumerate(r): p.rect(xs[i], y, xs[i + 1] - xs[i], 17, 0.5); p.text(xs[i] + 4, y + 12, v, 9.5)
        y += 17


def panels(p):
    """Tinted panels, a banner, a picture, filled cells, headings on bars."""
    p.text(50, 60, 'Garden news', 22, 'SB'); p.rect(50, 80, 495, 90, color=None, fill=HexColor('#f5efe0')); p.para(62, 100, 470, LOREM[:50], 10)
    p.rect(50, 185, 240, 60, color=None, fill=HexColor('#f5efe0')); p.rect(305, 185, 240, 60, color=None, fill=HexColor('#2d5a3d'))
    for i in range(60):
        for j in range(24): v = (i * 7 + j * 13 + i * j) % 90 + 60; p.rect(50 + i * 4, 260 + j * 4, 4, 4, color=None, fill=HexColor('#%02x%02x%02x' % (v, v + 20, v)))
    for i, g in enumerate(['#e0e0e0', '#c0c0c0', '#909090', '#505050']): p.rect(305 + i * 60, 260, 60, 96, color=None, fill=HexColor(g)); p.text(310 + i * 60, 350, 'A = 0.%d' % (i * 2), 8)
    y = 380
    for h in ['Attributes', 'Methods']:
        p.rect(50, y, 240, 18, color=None, fill=HexColor('#d8d8d8')); p.text(54, y + 13, h, 10.5, 'SB'); y += 32
        for r in [('width', 'number', '300'), ('height', 'number', '150')]:
            for i, v in enumerate(r): p.text(58 + i * 75, y, v, 9.5)
            y += 14
    y = 380
    for a, b in [('Name', 'Sample'), ('Poplar', LOREM[:14]), ('Willow', LOREM[14:30]), ('Alder', LOREM[30:44])]:
        for x, t in ((305, a), (428, b)):
            p.rect(x, y, 117, 52, color=None, fill=HexColor('#f0f0f0'))
            p.text(x + 6, y + 14, t, 9.5, 'SB') if isinstance(t, str) else p.para(x + 6, y + 14, 106, t[:9], 9.5)
        y += 57
    p.rect(50, 630, 495, 14, color=None, fill=HexColor('#ececec')); p.text(54, 641, 'Opening hours', 9.5, 'S', HexColor('#666666')); p.para(50, 660, 495, LOREM[:60], 10)


def report(p):
    """Accounts with rules above and below totals, an invoice table without a grid, a line to cut along."""
    p.text(50, 50, 'Statement of income', 15, 'SB'); y = 82; p.right(420, y, '2023', 9.5); p.right(545, y, '2024', 9.5, 'SB'); p.rule(50, y + 5, 545, y + 5, 1)
    p.rect(450, 88, 95, 262, color=None, fill=HexColor('#f0f0f0'))
    for i, (l, a, b) in enumerate([('Net profit', '233,512', '201,683'), ('Other income, net of tax', '', ''), ('Items that will not be reclassified', '', ''), ('Changes in fair value', '(31,874)', '64,457'), ('Benefit plans', '(23,574)', '84,501'), ('Total items', '(56,976)', '151,117'), ('Items that may be reclassified', '', ''), ('Exchange differences', '(49,360)', '61,880'), ('Cash flow hedges', '20', '92'), ('Total other income', '(108,750)', '214,271'), ('Income for the year', '124,762', '415,954')]):
        y += 24; p.text(50 + (i % 3) * 8, y, l, 9.5); p.right(420, y, a, 9.5); p.right(540, y, b, 9.5, 'SB')
        if i in (4, 5, 9, 10): p.rule(50, y + 8, 545, y + 8, 0.7)
        elif i % 2: p.rule(50, y + 8, 545, y + 8, 0.4, HexColor('#999999'), dash=([1, 1.5],))
    y = 400
    for x, h in [(50, 'Description')]: p.text(x, y, h, 10, 'SB')
    for x, h in [(340, 'Quantity'), (420, 'Price'), (545, 'Amount')]: p.right(x, y, h, 10, 'SB')
    p.rule(50, y + 11, 545, y + 11, 1); p.text(50, y + 28, 'Project management and branding workshop', 10); p.text(50, y + 40, 'with your team', 10)
    for x, h in [(340, '1.00'), (420, '250.00'), (545, '250.00')]: p.right(x, y + 28, h, 10)
    p.rule(50, y + 52, 545, y + 52, 0.8, HexColor('#aaaaaa')); p.right(420, y + 72, 'Total', 10, 'SB'); p.right(545, y + 72, '250.00', 10, 'SB')
    p.rule(300, y + 84, 545, y + 84, 1); p.text(50, y + 120, 'www.example.org', 9); p.rule(130, y + 122, 545, y + 122, 0.8)
    p.rule(50, 600, 545, 600, 1, dash=([6, 4],)); p.text(50, 632, 'PAYMENT ADVICE', 20); p.text(50, 660, 'Tolerance \u00b1 0.2 and \u00f7 or \u2264', 18, 'D'); p.rule(50, 780, 210, 780, 0.7); p.centre(297, 783, 'P.O. Box 15, Otley', 9); p.rule(384, 780, 545, 780, 0.7)


def drawing(p):
    """A technical drawing with a frame and a title block."""
    p.rect(30, 30, 782, 535, 1.2); p.circle(300, 250, 90, 1); p.rule(300, 250, 380, 210, 0.6); p.text(384, 208, 'R 45', 10)
    for i in range(1, 4): p.rule(30 + i * 195, 22, 30 + i * 195, 30, 0.8); p.text(120 + (i - 1) * 195, 27, str(i), 8)
    for i, l in enumerate(['DRAWN', 'CHECKED', 'QA', 'MFG', 'APPROVED']): p.rect(520, 465 + i * 20, 70, 20, 0.6); p.text(523, 472 + i * 20, l, 5.5); p.rect(590, 465 + i * 20, 42, 20, 0.6)
    p.rect(632, 465, 180, 50, 0.6); p.text(635, 473, 'TITLE', 5.5); p.rect(632, 515, 180, 50, 0.6); p.text(635, 523, 'DWG NO', 5.5)


PAGES = dict(sample=sample, panels=panels, report=report, drawing=drawing, underscores=underscores, rules=rules, leaders=leaders, table=table, checks=checks, combs=combs, shaded=shaded, hairlines=hairlines,
             dense=dense, contract=contract, history=history, article=article, invoice=invoice, letter=letter, slide=slide, contents=contents,
             resume=resume, statement=statement)
SIZES = dict(drawing=(842, 595), dense=(612, 792), resume=(612, 792), slide=(720, 405))


def texts(pdf):
    """Words joined into runs, in the shape the app gets from its PDF reader."""
    out = subprocess.run(['pdftotext', '-bbox', pdf, '-'], capture_output=True, check=True).stdout.decode()
    runs = []
    for a, b, c, d, s in re.findall(r'<word xMin="([-\d.]+)" yMin="([-\d.]+)" xMax="([-\d.]+)" yMax="([-\d.]+)">(.*?)</word>', out):
        x, y, x1, y1, s = float(a), float(b), float(c), float(d), html.unescape(s)
        q = runs[-1] if runs else None
        if q and abs(q['y'] - y) < 1 and -1 < x - q['x'] - q['w'] < (y1 - y) * .6: q['w'] = round(x1 - q['x'], 2); q['str'] += ' ' + s
        else: runs.append(dict(x=round(x, 2), y=round(y, 2), w=round(x1 - x, 2), h=round(y1 - y, 2), str=s, size=round((y1 - y) / .95, 1)))
    return runs


def save(name, pdf, blanks):
    with tempfile.TemporaryDirectory() as d:
        subprocess.run(['pdftoppm', '-gray', '-r', '144', '-singlefile', pdf, d + '/p'], check=True)
        with open(d + '/p.pgm', 'rb') as f, open(f'{HERE}/{name}.pgm.gz', 'wb') as g: g.write(gzip.compress(f.read(), 9, mtime=0))
    with open(f'{HERE}/{name}.json', 'w') as f: json.dump(dict(texts=texts(pdf), blanks=blanks), f, ensure_ascii=False, separators=(',', ':'))


def main():
    with tempfile.TemporaryDirectory() as d:
        for name in sys.argv[1:] or PAGES:
            p = Page(f'{d}/{name}.pdf', *SIZES.get(name, (595, 842))); PAGES[name](p); p.c.save(); save(name, f'{d}/{name}.pdf', p.blanks)


if __name__ == '__main__': main()
