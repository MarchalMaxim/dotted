import { PDFDict, PDFDocument, PDFName, PDFRawStream, StandardFonts } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import { listGlyphs, removeGlyphs } from '../../src/content/index.ts';
import {
  add, allStreams, areasOf, fixture, load, origin, pdfjsItems, poppler, popplerText, rawPage, removeAndCheck, render, renderDiff,
  standard, stream, textOf, type Doc,
} from './helpers.ts';

const everything = [{ x: -1e5, y: -1e5, w: 2e5, h: 2e5 }];
const newDoc = () => PDFDocument.create({ updateMetadata: false } as never);
const pageBytes = (doc: Doc, i = 0) => {
  const c = doc.getPage(i).node.Contents() as never;
  return (c as { asArray?: () => unknown[] }).asArray?.().map(String).join() ?? String(c);
};

describe('text operators', () => {
  const cases: Record<string, string> = {
    'Tj in the middle': 'BT /F1 14 Tf 20 200 Td (Keep SECRET this) Tj ( and this) Tj ET',
    'TJ with kerning': 'BT /F1 14 Tf 20 200 Td [(Ke) 20 (ep SE) -30 (CR) 15 (ET th) -400 (is)] TJ ( and this) Tj ET',
    'whole string': 'BT /F1 14 Tf 20 200 Td (Keep ) Tj (SECRET) Tj ( this) Tj 0 -20 Td (below) Tj ET',
    'char and word space, scaling': 'BT /F1 14 Tf 1.5 Tc 4 Tw 80 Tz 20 200 Td (Keep a SECRET this) Tj ( and this) Tj [(a) -100 (b)] TJ ET',
    'space inside the removed part': 'BT /F1 14 Tf 1 Tc 4 Tw 20 200 Td (xx) Tj (SECRET) Tj ( ) Tj (y z) Tj ET',
    "' and leading": "BT /F1 14 Tf 18 TL 20 200 Td (Keep) Tj (SECRET one) ' (two) ' T* (three) Tj ET",
    '" sets spacing for good': 'BT /F1 14 Tf 18 TL 20 200 Td (Keep it) Tj 5 1.5 (a SECRET one ) " (two and three) Tj T* (four five) Tj ET',
    'TD sets the leading': 'BT /F1 14 Tf 20 200 TD (Keep) Tj 5 -17 TD (a SECRET b) Tj T* (next) Tj (line) \' ET',
    'rise and matrices': 'q 1.2 0 0 0.9 10 10 cm BT /F1 1 Tf 14 0 0 14 20 200 Tm (Keep SECRET) Tj 0.3 Ts ( raised) Tj 0 Ts ( x) Tj 1 0 0 1 20 100 Tm /F1 9 Tf (more) Tj ET Q BT /F1 9 Tf 20 20 Td (end) Tj ET',
    'state kept by q and Q': 'BT /F1 10 Tf 2 Tc ET q BT /F1 20 Tf 0 Tc 20 200 Td (big SECRET x) Tj ET Q BT 20 100 Td (small) Tj ET Q Q BT 20 50 Td (still) Tj ET',
    'negative font size': 'BT /F1 -14 Tf -1 0 0 -1 20 200 Tm (Keep SECRET this) Tj ( more) Tj ET',
    'escapes, hex and names': 'BT /F#31 14 Tf 20 200 Td (Keep \\(\\123E\\\nCRET\\) th\\151s) Tj <204d6F7265> Tj ET',
    'no spaces between tokens': 'BT/F1 14 Tf 20 200 Td(Keep SECRET)Tj[(this)-200(too)]TJ ET',
    'comments': 'BT /F1 14 Tf % (nothing) Tj\n20 200 Td [(Keep ) % ]\n (SECRET this)] TJ ET',
  };
  for (const [name, content] of Object.entries(cases)) {
    it(name, async () => {
      const doc = await newDoc();
      rawPage(doc, content);
      const { after } = await removeAndCheck(doc, 0, 'SECRET', { upright: !/^negative/.test(name) });
      expect(await allStreams(after)).not.toContain('SECRET');
      if (poppler) expect(popplerText(after)).not.toContain('SECRET');
    });
  }

  it('leaves all other bytes as they were', async () => {
    const doc = await newDoc();
    const page = rawPage(doc, 'q  0.10 w%c\n0 0 m 5. 5 l S Q\rBT /F1 14 Tf 20 200 Td [(ab)3.50(cd)]TJ (xy)Tj ET  ');
    removeGlyphs(doc, page, areasOf(doc, page, 'x'));
    expect(await allStreams(await doc.save())).toContain(
      'q  0.10 w%c\n0 0 m 5. 5 l S Q\rBT /F1 14 Tf 20 200 Td [(ab)3.50(cd)]TJ  [-500 <79>] TJ  ET  ');
  });

  it('does not change a page when nothing is hit', async () => {
    const doc = await newDoc();
    const page = rawPage(doc, 'BT /F1 14 Tf 20 200 Td (Hello) Tj ET');
    const before = pageBytes(doc);
    expect(removeGlyphs(doc, page, [{ x: 0, y: 0, w: 5, h: 5 }])).toEqual({ removed: 0, complete: true });
    expect(removeGlyphs(doc, page, [])).toEqual({ removed: 0, complete: true });
    expect(pageBytes(doc)).toBe(before);
  });

  it('takes a font from an ExtGState', async () => {
    const doc = await newDoc();
    const font = add(doc, standard('Courier'));
    rawPage(doc, '/G1 gs BT 20 200 Td (Keep SECRET) Tj ( this) Tj ET', { ExtGState: { G1: { Font: [font, 14] } } });
    await removeAndCheck(doc, 0, 'SECRET');
  });

  it('describes glyphs as documented', async () => {
    const doc = await newDoc();
    const page = rawPage(doc, 'BT /F1 10 Tf 20 200 Td (A) Tj 3 Tr 0 2 -2 0 50 60 Tm (B) Tj ET');
    const { glyphs, complete } = listGlyphs(doc, page);
    expect(complete).toBe(true);
    expect(glyphs[0]).toMatchObject({ text: 'A', size: 10, invisible: false });
    expect(glyphs[0]!.rect).toEqual({ x: 20, y: 198, w: expect.closeTo(6.67), h: expect.closeTo(10) });
    expect(glyphs[0]!.center).toEqual({ x: expect.closeTo(23.335), y: expect.closeTo(203) });
    expect(glyphs[1]).toMatchObject({ text: 'B', size: 20, invisible: true });
    expect(glyphs[1]!.center).toEqual({ x: expect.closeTo(44), y: expect.closeTo(66.67) });
  });
});

describe('streams', () => {
  it('treats an array of streams as one', async () => {
    const doc = await newDoc();
    rawPage(doc, ['q 1 0 0 1 10 0 cm BT /F1 14', 'Tf 20 200 Td [(Keep SE)', '(CRET this)] TJ ET Q', 'BT /F1 9 Tf 20 20 Td (end) Tj ET Q', 'q Q']);
    const { after } = await removeAndCheck(doc, 0, 'SECRET');
    expect(await allStreams(after)).not.toContain('CRET');
  });

  it('refuses tokens cut in two', async () => {
    for (const parts of [['BT /F1 1', '4 Tf 20 200 Td (Hi) Tj ET'], ['BT /F1 14 Tf 20 200 Td (Hi t', 'here) Tj ET']]) {
      const doc = await newDoc();
      const page = rawPage(doc, parts), before = pageBytes(doc);
      expect(removeGlyphs(doc, page, everything)).toEqual({ removed: 0, complete: false });
      expect(pageBytes(doc)).toBe(before);
    }
  });

  it('reads the ASCII filters and passes over inline images', async () => {
    const doc = await newDoc();
    const page = rawPage(doc, '');
    const image = 'q 40 0 0 40 200 50 cm BI /W 4 /H 4 /CS /G /BPC 8 ID \x00 EI Q\xff(\x00[<~ EI q EI Q ';
    const content = Buffer.from(`${image.slice(0, image.indexOf('ID ') + 3 + 16)}\nEI Q BT /F1 14 Tf 20 200 Td (Keep SECRET this) Tj ET`, 'latin1');
    page.node.set(PDFName.Contents, doc.context.register(
      PDFRawStream.of(doc.context.obj({ Filter: ['ASCIIHexDecode'] }) as PDFDict, Buffer.from(`${content.toString('hex')}>`))));
    await removeAndCheck(doc, 0, 'SECRET');
  });

  it('gives up on what it cannot decode or parse, and changes nothing', async () => {
    const bad: [string, (doc: Doc) => void][] = [
      ['filter', doc => doc.getPage(0).node.set(PDFName.Contents, doc.context.register(
        PDFRawStream.of(doc.context.obj({ Filter: 'JBIG2Decode' }) as PDFDict, Buffer.from('abc'))))],
      ['flate', doc => doc.getPage(0).node.set(PDFName.Contents, doc.context.register(
        PDFRawStream.of(doc.context.obj({ Filter: 'FlateDecode' }) as PDFDict, Buffer.from('not flate at all'))))],
      ['syntax', doc => doc.getPage(0).node.set(PDFName.Contents, stream(doc, 'BT /F1 14 Tf 20 200 Td (Hi) Tj ET ) q'))],
      ['operator', doc => doc.getPage(0).node.set(PDFName.Contents, stream(doc, 'BT /F1 14 Tf 20 200 Td (Hi) Tj ET 1 foo'))],
      ['font', doc => doc.getPage(0).node.set(PDFName.Contents, stream(doc, 'BT /F2 14 Tf 20 200 Td (Hi) Tj /F1 14 Tf (Ho) Tj ET'))],
      ['no text object', doc => doc.getPage(0).node.set(PDFName.Contents, stream(doc, '/F1 14 Tf 20 200 Td (Hi) Tj'))],
      ['clipping text', doc => doc.getPage(0).node.set(PDFName.Contents, stream(doc, 'BT /F1 14 Tf 7 Tr 20 200 Td (Hi) Tj ET'))],
      ['nothing there', doc => doc.getPage(0).node.set(PDFName.Resources, PDFName.of('Oops'))],
    ];
    for (const [name, spoil] of bad) {
      const doc = await newDoc();
      const page = rawPage(doc, 'BT /F1 14 Tf 20 200 Td (Hi) Tj ET');
      spoil(doc);
      const before = pageBytes(doc), objects = doc.context.enumerateIndirectObjects().length;
      expect(removeGlyphs(doc, page, everything), name).toEqual({ removed: 0, complete: false });
      expect(pageBytes(doc)).toBe(before);
      expect(doc.context.enumerateIndirectObjects().length).toBe(objects);
    }
  });

  it('lets pdf-lib go on drawing on the page afterwards', async () => {
    const doc = await newDoc();
    const page = doc.addPage([400, 300]), font = await doc.embedFont(StandardFonts.Helvetica);
    page.drawText('First SECRET words', { x: 20, y: 200, size: 14, font });
    await doc.flush(); // puts the font in the document
    removeGlyphs(doc, page, areasOf(doc, page, 'SECRET'));
    page.drawText('Second words', { x: 20, y: 100, size: 14, font });
    const bytes = await doc.save();
    expect((await pdfjsItems(bytes)).map(i => i.str)).toEqual(['First', 'words', 'Second words']);
    // Again, on a page that was loaded, which pdf-lib wraps in q … Q.
    const again = await load(bytes), page2 = again.getPage(0);
    page2.drawText('Third', { x: 20, y: 50, size: 14, font: await again.embedFont(StandardFonts.Courier) });
    await again.flush();
    removeGlyphs(again, page2, areasOf(again, page2, 'Second'));
    page2.drawText('Fourth', { x: 20, y: 20, size: 14 });
    expect((await pdfjsItems(await again.save())).map(i => i.str)).toEqual(['First', 'words', 'words', 'Third', 'Fourth']);
  });
});

describe('fonts', () => {
  const show = 'BT /F1 14 Tf 0.53 Tc 3 Tw 20 200 Td (Keep SECRET this) Tj ( more) Tj ET';

  it('uses Widths, FirstChar and MissingWidth', async () => {
    const doc = await newDoc();
    const widths = Array.from({ length: 80 }, (_, i) => 400 + i * 5);
    // The space, code 32, lies before FirstChar.
    rawPage(doc, show, { Font: { F1: { ...standard('Helvetica'), FirstChar: 40, LastChar: 119, Widths: add(doc, widths), FontDescriptor: { Type: 'FontDescriptor', FontName: 'Helvetica', Flags: 32, MissingWidth: 321 } } } });
    await removeAndCheck(doc, 0, 'SECRET');
  });

  for (const name of ['Times-Italic', 'Courier-Bold', 'Helvetica-Bold', 'Arial,Bold', 'TimesNewRomanPSMT']) {
    it(`knows the widths of ${name}`, async () => {
      const doc = await newDoc();
      rawPage(doc, show, { Font: { F1: standard(name) } });
      await removeAndCheck(doc, 0, 'SECRET');
    });
  }

  it('reads Differences and ToUnicode', async () => {
    const doc = await newDoc();
    const toUnicode = stream(doc, 'begincmap 1 begincodespacerange <00> <ff> endcodespacerange 1 beginbfchar <02> <0058> endbfchar endcmap');
    const page = rawPage(doc, 'BT /F1 14 Tf 20 200 Td <010203> Tj ET', { Font: { F1: { ...standard('Helvetica'), Encoding: { Differences: [1, 'eacute', 'B', 'germandbls'] }, ToUnicode: toUnicode } } });
    expect(textOf(listGlyphs(doc, page).glyphs)).toBe('éXß');
  });

  it('gives control codes in standard fonts no width, as readers do', async () => {
    const doc = await newDoc();
    rawPage(doc, 'BT /F1 14 Tf 20 200 Td (a\\000b SECRET \\001c) Tj (d) Tj ET');
    const page = doc.getPage(0), { glyphs } = listGlyphs(doc, page);
    expect(glyphs[1]!.rect.w).toBe(0);
    const x = glyphs.at(-1)!.rect.x, before = await doc.save();
    removeGlyphs(doc, page, glyphs.slice(0, 11).map(g => ({ ...g.center, w: 0, h: 0 })));
    const after = await doc.save();
    expect((await pdfjsItems(after)).at(-1)!.x).toBeLessThan(x);
    if (poppler) expect(renderDiff(before, after, glyphs.slice(0, 11), 300)).toMatchObject({ outside: 0 });
  });

  it('gives up on a font whose widths nobody can know', async () => {
    const doc = await newDoc();
    const page = rawPage(doc, show, { Font: { F1: standard('Monaco') } });
    expect(removeGlyphs(doc, page, everything)).toEqual({ removed: 0, complete: false });
  });

  const box = (n: number) => `${n} 0 0 0 500 700 d1 0 0 500 700 re f`;
  for (const [name, scale, size, matrix] of [
    ['usual', 0.001, 14, '1 0 0 1 20 200'], ['bitmap-like, of size 1', 1, 1, '.014 0 0 .014 20 200'],
    ['with glyphs upside down', -0.001, 14, '1 0 0 -1 20 200'],
  ] as const) {
    it(`Type 3, ${name}`, async () => {
      const doc = await newDoc();
      const procs = { a: stream(doc, box(600)), b: stream(doc, box(700)) };
      rawPage(doc, `BT /F1 ${size} Tf 1 0 0 1 0 0 Tm ${matrix} Tm (aabba) Tj (ab) Tj ET`, { Font: { F1: {
        Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 0, 0], FontMatrix: [Math.abs(scale), 0, 0, scale, 0, 0], CharProcs: procs,
        Encoding: { Differences: [97, 'a', 'b'] }, FirstChar: 97, LastChar: 98, Widths: [600, 700], Resources: {},
      } } });
      const page = doc.getPage(0), { glyphs } = listGlyphs(doc, page);
      expect(glyphs[0]!.size).toBeGreaterThan(8);
      expect(glyphs[0]!.size).toBeLessThan(22);
      // The boxes stand on y = 200 and are 9.8 high.
      expect(glyphs[0]!.center.y).toBeGreaterThan(200);
      expect(glyphs[0]!.center.y).toBeLessThan(209.8);
      await removeAndCheck(doc, 0, 'bb', { upright: false });
    });
  }

  const composite = (doc: Doc, encoding: unknown, extra: object = {}) => ({
    Type: 'Font', Subtype: 'Type0', BaseFont: 'Test', Encoding: encoding,
    ToUnicode: stream(doc, 'begincmap 1 begincodespacerange <0000> <ffff> endcodespacerange 2 beginbfrange <0000> <00ff> <0000> <8100> <81ff> <0100> endbfrange endcmap'),
    DescendantFonts: [add(doc, {
      Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'Test', CIDSystemInfo: { Registry: 'Adobe', Ordering: 'Identity', Supplement: 0 },
      FontDescriptor: { Type: 'FontDescriptor', FontName: 'Test', Flags: 4, FontBBox: [0, 0, 1000, 1000], Ascent: 800, Descent: -200, ItalicAngle: 0, CapHeight: 700, StemV: 80 },
      DW: 500, W: [65, [700, 650], 67, 70, 600, 83, [550]], ...extra,
    })],
  });
  const wide = (s: string) => `<${[...s].map(c => c.charCodeAt(0).toString(16).padStart(4, '0')).join('')}>`;

  it('Type 0 with Identity-H, DW and W', async () => {
    const doc = await newDoc();
    rawPage(doc, `BT /F1 14 Tf 1 Tc 5 Tw 20 200 Td ${wide('Keep SECRET ')} Tj [${wide('A')} 50 ${wide('BC')}] TJ ET`, { Font: { F1: composite(doc, 'Identity-H') } });
    await removeAndCheck(doc, 0, 'SECRET', { visible: false });
  });

  it('Type 0 with an embedded CMap of one and two bytes', async () => {
    const doc = await newDoc();
    const cmap = stream(doc, `begincmap /WMode 0 def 2 begincodespacerange <00> <7f> <8100> <81ff> endcodespacerange
      1 begincidrange <00> <7f> 0 endcidrange 1 begincidchar <8141> 66 endcidchar 1 begincidrange <8142> <8150> 67 endcidrange endcmap`, { Type: 'CMap' });
    const page = rawPage(doc, 'BT /F1 14 Tf 5 Tw 20 200 Td (Keep SECRET \x81\x41 x) Tj (yz) Tj ET', { Font: { F1: composite(doc, cmap) } });
    const { glyphs } = listGlyphs(doc, page);
    expect(textOf(glyphs)).toBe('Keep SECRET \u0141 xyz');
    expect(glyphs[12]!.rect.w).toBeCloseTo(0.65 * 14);
    await removeAndCheck(doc, 0, 'SECRET', { visible: false });
  });

  it('vertical writing', async () => {
    const doc = await newDoc();
    rawPage(doc, `BT /F1 14 Tf -1 Tc 100 280 Td [${wide('ABSEC')} 100 ${wide('RETAB')}] TJ ${wide('C')} Tj ET`,
      { Font: { F1: composite(doc, 'Identity-V', { DW2: [800, -900], W2: [66, [-1200, 300, 700]] }) } });
    const page = doc.getPage(0), { glyphs, complete } = listGlyphs(doc, page);
    expect(complete).toBe(true);
    // Advances run down the page: 0.9 em and 1 of character space, then 1.2 em for B.
    expect(glyphs[0]!.rect).toEqual({ x: expect.closeTo(100 - 4.9), y: expect.closeTo(280 - 12.6), w: expect.closeTo(9.8), h: expect.closeTo(12.6) });
    expect(glyphs[1]!.rect.y + glyphs[1]!.rect.h).toBeCloseTo(280 - 13.6);
    expect(glyphs[2]!.rect.y + glyphs[2]!.rect.h).toBeCloseTo(280 - 13.6 - 17.8);
    await removeAndCheck(doc, 0, 'SECRET', { upright: false, visible: false });
  });

  it('reports a predefined CMap it does not have, and leaves the stream alone', async () => {
    const doc = await load(fixture('japanese.pdf')), page = doc.getPage(0), before = pageBytes(doc);
    expect(listGlyphs(doc, page).complete).toBe(false);
    expect(removeGlyphs(doc, page, everything)).toEqual({ removed: 0, complete: false });
    expect(pageBytes(doc)).toBe(before);
  });
});

describe('forms', () => {
  const form = (doc: Doc, content: string, dict: object = {}) =>
    stream(doc, content, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 400, 300], ...dict });
  const own = { Resources: { Font: { F1: standard('Times-Roman') } } };

  it('changes a copy, for this page only', async () => {
    const doc = await newDoc();
    const head = form(doc, 'BT /F1 14 Tf 20 200 Td (Keep SECRET this) Tj ET', { ...own, Matrix: [1, 0, 0, 1, 10, 20] });
    const shared = add(doc, { XObject: { Fm1: head } });
    for (let i = 0; i < 2; i++) rawPage(doc, 'q 1.1 0 0 1.1 0 0 cm /Fm1 Do Q').node.set(PDFName.Resources, shared);
    const before = await doc.save();
    const { after } = await removeAndCheck(doc, 0, 'SECRET');
    expect((await pdfjsItems(after, 2)).map(i => i.str)).toEqual(['Keep SECRET this']);
    if (poppler) expect(render(after, 2).pixels.equals(render(before, 2).pixels)).toBe(true);
  });

  it('changes one of several uses on a page', async () => {
    const doc = await newDoc();
    const stamp = form(doc, 'BT /F1 14 Tf 0 0 Td (Name here) Tj ET', own);
    const page = rawPage(doc, 'q 1 0 0 1 20 200 cm /S Do Q q 1 0 0 1 20 100 cm /S Do Q', { XObject: { S: stamp } });
    expect(removeGlyphs(doc, page, [{ x: 0, y: 190, w: 400, h: 30 }])).toEqual({ removed: 9, complete: true });
    const items = await pdfjsItems(await doc.save());
    expect(items.map(i => [i.str, i.y])).toEqual([['Name here', 100]]);
  });

  it('goes into nested forms, with inherited resources and text state', async () => {
    const doc = await newDoc();
    const inner = form(doc, 'BT 20 100 Td (inner SECRET text) Tj ET');
    const outer = form(doc, 'BT 20 150 Td (outer) Tj ET q /In Do Q', { Resources: { Font: { F1: standard('Courier') }, XObject: { In: inner } } });
    rawPage(doc, '/F1 14 Tf 1 Tc /Out Do BT 20 20 Td (page) Tj ET', { XObject: { Out: outer } });
    const { after } = await removeAndCheck(doc, 0, 'SECRET');
    expect(await allStreams(after)).not.toContain('SECRET');
  });

  it('leaves nothing of a form that only this page used, resources inherited or not', async () => {
    for (const inherit of [false, true]) {
      const doc = await newDoc();
      const page = rawPage(doc, '/A Do', { XObject: { A: form(doc, 'BT /F1 14 Tf 20 200 Td (SECRET) Tj ET', own) } });
      if (inherit) {
        doc.catalog.Pages().set(PDFName.Resources, page.node.Resources()!);
        page.node.delete(PDFName.Resources);
      }
      const bytes = await doc.save(), again = await load(bytes);
      expect(await allStreams(bytes)).toContain('SECRET');
      expect(removeGlyphs(again, again.getPage(0), everything)).toEqual({ removed: 6, complete: true });
      expect(await allStreams(await again.save())).not.toContain('SECRET');
    }
  });

  it('keeps a stream that another page shares', async () => {
    const doc = await newDoc();
    const page = rawPage(doc, 'BT /F1 14 Tf 20 200 Td (Shared) Tj ET');
    rawPage(doc, '').node.set(PDFName.Contents, page.node.get(PDFName.Contents)!);
    removeGlyphs(doc, page, everything);
    const bytes = await doc.save();
    expect(await pdfjsItems(bytes, 1)).toEqual([]);
    expect((await pdfjsItems(bytes, 2)).map(i => i.str)).toEqual(['Shared']);
  });

  it('survives forms that draw themselves or never stop', async () => {
    const doc = await newDoc();
    const a = form(doc, 'BT /F1 14 Tf 20 200 Td (Loop) Tj ET /A Do', own);
    (doc.context.lookup(a) as PDFRawStream).dict.lookup(PDFName.Resources, PDFDict).set(PDFName.XObject, doc.context.obj({ A: a }));
    const page = rawPage(doc, '/A Do BT /F1 14 Tf 20 100 Td (page) Tj ET', { XObject: { A: a } });
    expect(listGlyphs(doc, page)).toMatchObject({ complete: false });
    expect(textOf(listGlyphs(doc, page).glyphs)).toBe('Looppage');
    // A copy of the form would draw the original once more. The page itself can still be changed.
    expect(removeGlyphs(doc, page, everything)).toEqual({ removed: 4, complete: false });
    expect(textOf(listGlyphs(doc, page).glyphs)).toBe('Loop');

    let last = form(doc, 'BT /F1 14 Tf 20 200 Td (x) Tj ET', own);
    for (let i = 0; i < 15; i++) last = form(doc, '/N Do '.repeat(20), { Resources: { XObject: { N: last } } });
    const bomb = rawPage(doc, '/N Do', { XObject: { N: last } }), start = performance.now();
    expect(removeGlyphs(doc, bomb, [{ x: 0, y: 0, w: 1, h: 1 }])).toEqual({ removed: 0, complete: false });
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it('owns up to text in patterns', async () => {
    const doc = await newDoc();
    const tile = stream(doc, 'BT /F1 9 Tf (tile) Tj ET', { PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 30, 30], XStep: 30, YStep: 30, ...own });
    const page = rawPage(doc, '/Pattern cs /P scn 0 0 90 90 re f', { Pattern: { P: tile } });
    expect(listGlyphs(doc, page)).toEqual({ glyphs: [], complete: false });
  });
});

describe('ActualText', () => {
  it('goes with the glyphs it stands for, and only with those', async () => {
    const doc = await newDoc();
    const props = { XObject: {}, Properties: { P1: add(doc, { ActualText: 'x', MCID: 7 }), P2: add(doc, { ActualText: 'y' }) } };
    const font = { F1: standard('Helvetica') };
    rawPage(doc, `/Span <</MCID 1/ActualText(SECRET)/Lang(en)>> BDC BT /F1 14 Tf 20 200 Td (SECRET) Tj ET EMC
      /Span <</ActualText (kept)>> BDC BT 20 150 Td (kept) Tj ET EMC
      /Span /P1 BDC BT 20 100 Td (SECRET) Tj ET EMC /Span /P2 BDC BT 20 50 Td (y) Tj ET EMC`, { ...props, Font: font });
    const page = doc.getPage(0);
    expect(removeGlyphs(doc, page, areasOf(doc, page, 'SECRET'))).toEqual({ removed: 12, complete: true });
    const bytes = await doc.save(), all = await allStreams(bytes);
    expect(all).not.toMatch(/SECRET|ActualText \/x/);
    expect(all).toMatch(/\/MCID 1\s+\/Lang\(en\)>> BDC/);
    expect(all).toMatch(/\/MCID 7/);
    if (poppler) expect(popplerText(bytes).trim().split(/\s+/)).toEqual(['kept', 'y']);
  });
});

describe('a letter made with ReportLab', () => {
  it('agrees with pdf.js on every position', async () => {
    const bytes = fixture('letter.pdf'), doc = await load(bytes);
    const { glyphs, complete } = listGlyphs(doc, doc.getPage(0));
    expect(complete).toBe(true);
    expect(glyphs.filter(g => g.invisible).map(g => g.text).join('')).toBe('This layer cannot be seen.');
    for (const item of await pdfjsItems(bytes)) {
      if (Math.abs(item.transform[1]!) > 0.01) continue; // the turned line
      expect(Math.min(...glyphs.map(g => Math.hypot(origin(g).x - item.x, origin(g).y - item.y)))).toBeLessThan(0.05);
    }
  });
  for (const word of ['Northwind', 'invoice', '1,250', 'Squeezed', 'keep', 'Raised', 'centred', 'picture']) {
    it(`removes "${word}"`, async () => {
      await removeAndCheck(await load(fixture('letter.pdf')), 0, word, { upright: false });
    });
  }
  it('removes several at once, invisible ones too', async () => {
    const doc = await load(fixture('letter.pdf')), page = doc.getPage(1);
    const areas = ['Harbour', 'Ms', 'cannot', 'words'].flatMap(w => areasOf(doc, page, w));
    const { after } = await removeAndCheck(doc, 1, areas, { upright: false });
    expect((await pdfjsItems(after, 1)).map(i => i.str).join(' ')).toMatch(/Harbour.*cannot/);
  });
});
