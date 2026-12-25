import { PDFDocument, StandardFonts, rgb } from '@cantoo/pdf-lib';

/** A made-up paper form, with no fields in it, to try the app on. */
export async function samplePdf(): Promise<Uint8Array<ArrayBuffer>> {
  const doc = await PDFDocument.create();
  doc.setTitle('Library membership form (sample)');
  const sans = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.1, 0.1, 0.12), grey = rgb(0.45, 0.45, 0.48);
  const page = doc.addPage([595, 842]);
  const text = (p: typeof page, s: string, x: number, y: number, size = 10.5, font = sans, color = ink) => p.drawText(s, { x, y: 842 - y, size, font, color });
  const rule = (x1: number, x2: number, y: number) => page.drawLine({ start: { x: x1, y: 842 - y }, end: { x: x2, y: 842 - y }, thickness: 0.7, color: grey });
  const box = (x: number, y: number, w: number, h: number) => page.drawRectangle({ x, y: 842 - y - h, width: w, height: h, borderColor: grey, borderWidth: 0.8 });

  text(page, 'Millbrook Library', 50, 66, 20, bold);
  text(page, 'Membership form. Please use one form for each person.', 50, 86, 10.5, sans, grey);

  text(page, 'About you', 50, 124, 13, bold);
  text(page, 'First name', 50, 154); rule(110, 290, 156);
  text(page, 'Last name', 305, 154); rule(362, 545, 156);
  text(page, 'Address', 50, 184); rule(110, 545, 186);
  text(page, 'Town', 50, 214); rule(110, 290, 216);
  text(page, 'Postcode', 305, 214); rule(362, 545, 216);
  text(page, 'Email', 50, 244); rule(110, 545, 246);
  text(page, 'Date of birth', 50, 281);
  for (let i = 0; i < 8; i++) box(122 + i * 20, 266, 20, 22);
  text(page, 'DDMMYYYY', 290, 281, 8.5, sans, grey);

  text(page, 'Your membership', 50, 326, 13, bold);
  [['Adult', 50], ['Under 18', 150], ['Family', 270], ['Student', 380]].forEach(([l, x]) => { box(+x, 342, 11, 11); text(page, String(l), +x + 18, 352); });
  text(page, 'Have you been a member before?', 50, 380);
  [['Yes', 250], ['No', 310]].forEach(([l, x]) => {
    page.drawCircle({ x: +x + 5.5, y: 842 - 376, size: 5.5, borderColor: grey, borderWidth: 0.8 });
    text(page, String(l), +x + 17, 380);
  });
  box(50, 398, 247, 38); box(297, 398, 248, 38);
  text(page, 'Phone', 55, 409, 7.5, sans, grey); text(page, 'Emergency contact', 302, 409, 7.5, sans, grey);

  text(page, 'What do you like to read?', 50, 470, 13, bold);
  box(50, 482, 495, 84);

  text(page, 'I agree to look after what I borrow and to bring it back on time.', 50, 602);
  rule(50, 310, 664); rule(350, 545, 664);
  text(page, 'Signature', 50, 677, 8.5, sans, grey); text(page, 'Date', 350, 677, 8.5, sans, grey);
  text(page, 'A made-up form for trying the app.', 50, 800, 8.5, sans, grey);

  const p2 = doc.addPage([595, 842]);
  text(p2, 'Reading group', 50, 66, 20, bold);
  ['Dear members,', '', 'Our next meeting is on Tuesday 14 March at 6.30 pm in the small hall.', 'Tea and biscuits will be served, as always.', '',
    'This month we are reading a book about the sea. Copies are waiting', 'for you at the front desk. Late fees are 20p a day.', '', 'See you there,', 'The library team']
    .forEach((l, i) => text(p2, l, 50, 104 + i * 18, 11.5));
  text(p2, 'Things to try on this page', 50, 330, 13, bold);
  ['Edit: tap the line with the date and change it.', 'Erase: tap the sentence about late fees.', 'Draw: highlight the time of the meeting.']
    .forEach((l, i) => text(p2, l, 50, 354 + i * 18));
  return (await doc.save()) as Uint8Array<ArrayBuffer>;
}
