import { PDFDict, PDFDocument, PDFName, PDFRawStream } from '@cantoo/pdf-lib';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { listGlyphs, listImages, removeImages } from '../../src/content/index.ts';
import type { Rect } from '../../src/types.ts';
import { add, fixture, load, pdfjsItems, poppler, rawPage, render, standard, stream, textOf, type Doc } from './helpers.ts';

const newDoc = () => PDFDocument.create({ updateMetadata: false } as never);
const box = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });

/** A grey image of 8 × 8 with one shade, so that its data can be told from others. */
const image = (doc: Doc, shade: number, dict: Record<string, unknown> = {}) => stream(doc, new Uint8Array(64).fill(shade), {
  Type: 'XObject', Subtype: 'Image', Width: 8, Height: 8, ColorSpace: 'DeviceGray', BitsPerComponent: 8, ...dict,
});
const imageObjects = (doc: Doc) => doc.context.enumerateIndirectObjects()
  .filter(([, o]) => o instanceof PDFRawStream && o.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')).length;

/** Images pdf.js would paint on a page. */
async function painted(bytes: Uint8Array, page = 1) {
  const pdf = await getDocument({ data: Uint8Array.from(bytes), verbosity: 0 }).promise;
  const { fnArray } = await (await pdf.getPage(page)).getOperatorList();
  await pdf.loadingTask.destroy();
  const ops = [OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintSolidColorImageMask];
  return fnArray.filter(f => ops.includes(f as never)).length;
}

/** Pixels that changed, inside `area` and outside it. The page is 300 high. */
function changed(before: Uint8Array, after: Uint8Array, area: Rect, page = 1) {
  const a = render(before, page), b = render(after, page);
  let inside = 0, outside = 0;
  a.pixels.forEach((v, i) => {
    if (v === b.pixels[i]) return;
    const x = (i % a.w) / 2, y = 300 - Math.floor(i / a.w) / 2;
    if (x >= area.x - 1 && x <= area.x + area.w + 1 && y >= area.y - 1 && y <= area.y + area.h + 1) inside++; else outside++;
  });
  return { inside, outside };
}

describe('images', () => {
  it('lists them where they are painted', async () => {
    const doc = await newDoc();
    const page = rawPage(doc, `q 100 0 0 50 20 30 cm /Im1 Do Q q 0 40 -60 0 200 100 cm /Im1 Do Q
      q 2 0 0 2 0 0 cm 10 0 0 10 5 6 cm BI /W 1 /H 1 /CS /G /BPC 8 ID x EI Q /Im2 Do`, { XObject: { Im1: image(doc, 90) } });
    expect(listImages(doc, page)).toEqual({
      images: [box(20, 30, 100, 50), box(140, 100, 60, 40), box(10, 12, 20, 20)].map(rect => ({ rect })), complete: true,
    });
  });

  it('removes one of several places where the same image is painted', async () => {
    const doc = await newDoc();
    const mask = image(doc, 200);
    rawPage(doc, `0.5 g q 100 0 0 50 20 30 cm /Im1 Do Q q 1 0 0 1 100 0 cm 100 0 0 50 100 30 cm /Im1 Do Q 0 0 9 9 re f
      BT /F1 14 Tf 20 200 Td (Text stays) Tj ET`, { XObject: { Im1: image(doc, 90, { SMask: mask }) } });
    const before = await doc.save(), page = doc.getPage(0);
    expect(removeImages(doc, page, [{ rect: box(201, 29, 100, 51), exact: true }])).toEqual({ removed: 1, complete: true });
    const after = await doc.save();
    expect([await painted(before), await painted(after)]).toEqual([2, 1]);
    expect(imageObjects(await load(after))).toBe(2);
    if (poppler) expect(changed(before, after, box(200, 30, 100, 50))).toEqual({ inside: expect.any(Number), outside: 0 });

    // Without the last one, the image and its soft mask leave the file.
    expect(removeImages(doc, page, [{ rect: box(20, 30, 100, 50), exact: true }])).toEqual({ removed: 1, complete: true });
    const last = await load(await doc.save());
    expect(imageObjects(last)).toBe(0);
    expect(page.node.Resources()!.lookup(PDFName.of('XObject'), PDFDict).keys()).toEqual([]);
    expect(textOf(listGlyphs(last, last.getPage(0)).glyphs)).toBe('Text stays');
  });

  it('is strict about exact boxes and generous about whole areas', async () => {
    const doc = await newDoc();
    const page = rawPage(doc, 'q 100 0 0 50 20 30 cm /A Do Q q 20 0 0 20 30 40 cm /B Do Q', { XObject: { A: image(doc, 1), B: image(doc, 2) } });
    const none = { removed: 0, complete: true };
    expect(removeImages(doc, page, [])).toEqual(none);
    expect(removeImages(doc, page, [{ rect: box(18, 30, 104, 50), exact: true }])).toEqual(none);
    expect(removeImages(doc, page, [{ rect: box(33, 30, 100, 50) }, { rect: box(30, 40, 20, 18) }])).toEqual({ removed: 0, complete: true });
    expect(removeImages(doc, page, [{ rect: box(31, 41, 100, 50) }])).toEqual({ removed: 1, complete: true });
    expect(listImages(doc, page).images).toEqual([{ rect: box(20, 30, 100, 50) }]);
    expect(removeImages(doc, page, [{ rect: box(0, 0, 400, 300) }])).toEqual({ removed: 1, complete: true });
    expect(listImages(doc, page).images).toEqual([]);
  });

  it('removes masks and inline images', async () => {
    const doc = await newDoc();
    const mask = image(doc, 0x55, { ImageMask: true, BitsPerComponent: 1, Width: 64, ColorSpace: undefined });
    rawPage(doc, '1 0 0 rg q 50 0 0 50 20 30 cm /M Do Q q 50 0 0 50 100 30 cm\nBI /W 2 /H 2 /CS /G /BPC 8 ID \x00 EI\nEI Q 0 0 1 rg 200 30 50 50 re f', { XObject: { M: mask } });
    const page = doc.getPage(0), before = await doc.save();
    expect(removeImages(doc, page, [{ rect: box(100, 30, 50, 50), exact: true }])).toEqual({ removed: 1, complete: true });
    const middle = await doc.save();
    expect(removeImages(doc, page, [{ rect: box(20, 30, 50, 50), exact: true }])).toEqual({ removed: 1, complete: true });
    const after = await doc.save();
    expect([await painted(before), await painted(middle), await painted(after)]).toEqual([2, 1, 0]);
    if (poppler) {
      expect(changed(before, middle, box(100, 30, 50, 50)).outside).toBe(0);
      expect(changed(middle, after, box(20, 30, 50, 50))).toEqual({ inside: expect.any(Number), outside: 0 });
    }
  });

  it('reaches into forms, for one page only', async () => {
    for (const inherits of [false, true]) {
      const doc = await newDoc(), Im = image(doc, 90);
      const form = stream(doc, 'q 50 0 0 50 0 0 cm /Im Do Q BT /F1 9 Tf 0 60 Td (logo) Tj ET', {
        Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 100],
        ...(inherits ? {} : { Resources: { XObject: { Im }, Font: { F1: standard('Courier') } } }),
      });
      const shared = add(doc, { XObject: inherits ? { Fm: form, Im } : { Fm: form }, Font: { F1: standard('Courier') } });
      for (let i = 0; i < 2; i++) {
        rawPage(doc, 'q 1 0 0 1 20 20 cm /Fm Do Q q 1 0 0 1 200 20 cm /Fm Do Q').node.set(PDFName.Resources, shared);
      }
      const area = box(200, 20, 50, 50), before = await doc.save();
      expect(removeImages(doc, doc.getPage(0), [{ rect: area, exact: true }])).toEqual({ removed: 1, complete: true });
      const after = await doc.save();
      expect([await painted(after), await painted(after, 2)]).toEqual([1, 2]);
      expect((await pdfjsItems(after)).map(i => i.str)).toEqual(['logo', 'logo']);
      if (poppler) expect(changed(before, after, area)).toEqual({ inside: expect.any(Number), outside: 0 });

      for (const page of doc.getPages()) removeImages(doc, page, [{ rect: box(0, 0, 400, 300) }]);
      const last = await load(await doc.save());
      expect(imageObjects(last)).toBe(0);
      expect((await pdfjsItems(await last.save(), 2)).map(i => i.str)).toEqual(['logo', 'logo']);
    }
  });

  it('does not mind text it cannot follow, but gives up on a broken stream', async () => {
    const doc = await newDoc();
    const content = 'q 50 0 0 50 20 30 cm /A Do Q BT /Nope 9 Tf (x) Tj ET', XObject = { A: image(doc, 1) };
    const good = rawPage(doc, content, { XObject }), bad = rawPage(doc, `${content} ]`, { XObject });
    const all = [{ rect: box(0, 0, 400, 300) }];
    expect(removeImages(doc, good, all)).toEqual({ removed: 1, complete: true });
    const contents = bad.node.get(PDFName.Contents);
    expect(removeImages(doc, bad, all)).toEqual({ removed: 0, complete: false });
    expect(bad.node.get(PDFName.Contents)).toBe(contents);
  });

  it('owns up to images in patterns', async () => {
    const doc = await newDoc();
    const tile = stream(doc, 'q 9 0 0 9 0 0 cm /A Do Q', { PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 9, 9], XStep: 9, YStep: 9, Resources: { XObject: { A: image(doc, 1) } } });
    const page = rawPage(doc, '/Pattern cs /P scn 0 0 90 90 re f', { Pattern: { P: tile } });
    expect(listImages(doc, page)).toEqual({ images: [], complete: false });
  });

  it('works on a page made with ReportLab', async () => {
    const doc = await load(fixture('letter.pdf')), page = doc.getPage(0);
    const { images } = listImages(doc, page);
    expect(images).toEqual([{ rect: { x: expect.closeTo(40), y: expect.closeTo(60), w: expect.closeTo(60), h: expect.closeTo(60) } }]);
    const text = textOf(listGlyphs(doc, page).glyphs);
    expect(removeImages(doc, page, [{ rect: images[0]!.rect, exact: true }])).toEqual({ removed: 1, complete: true });
    const after = await doc.save(), again = await load(after);
    expect([await painted(after), await painted(after, 2)]).toEqual([0, 1]);
    expect(textOf(listGlyphs(again, again.getPage(0)).glyphs)).toBe(text);
  });
});
