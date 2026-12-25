import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import { listGlyphs, listImages } from '../../src/content/index.ts';
import type { Item } from '../../src/model.ts';
import { exportPdf } from '../../src/pdf/export.ts';

/** One white pixel. */
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';
const H = 400;

/** "Secret words" at the top, a picture in the middle, and with `scan` a picture behind it all. */
async function sample(scan = false) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, H]);
  const img = await doc.embedPng(PIXEL);
  if (scan) page.drawImage(img, { x: 0, y: 0, width: 300, height: H });
  else {
    page.drawText('Secret words', { x: 40, y: H - 50, size: 12, font: await doc.embedFont(StandardFonts.Helvetica) });
    page.drawImage(img, { x: 40, y: H - 200, width: 100, height: 80 });
  }
  return doc.save();
}
const save = async (bytes: Uint8Array, items: Item[], fields: Record<string, string> = {}, flatten = false) => {
  const r = await exportPdf(bytes, {
    flatten, state: { pages: [{ id: 'p', src: 0, turn: 0, items }], fields },
    toView: () => [1, 0, 0, -1, 0, H], rasterize: async () => { throw new Error('not needed'); },
  });
  const doc = await PDFDocument.load(r.bytes), page = doc.getPage(0);
  return { ...r, text: listGlyphs(doc, page).glyphs.length, images: listImages(doc, page).images.map(i => i.rect) };
};
const near = (r: { x: number; y: number; w: number; h: number }, x: number, y: number, w: number, h: number) => {
  expect(r.x).toBeCloseTo(x, 1); expect(r.y).toBeCloseTo(y, 1); expect(r.w).toBeCloseTo(w, 1); expect(r.h).toBeCloseTo(h, 1);
};
const box = { rot: 0 } as const;
const area = { x: 40, y: 120, w: 100, h: 80 };

describe('exportPdf', () => {
  it('puts a new picture in the place of an old one', async () => {
    const r = await save(await sample(), [{ id: 'a', type: 'image', src: PIXEL, ...box, x: 60, y: 130, w: 60, h: 60, replaces: { area, cover: '#ffffff' } }]);
    expect(r.images).toHaveLength(1);
    near(r.images[0], 60, H - 190, 60, 60);
    expect(r.notes).toEqual([]);
    expect(r.text).toBeGreaterThan(0);
  });
  it('takes a picture out of the file', async () => {
    const r = await save(await sample(), [{ id: 'a', type: 'erase', picture: true, color: '#ffffff', ...box, ...area }]);
    expect(r.images).toHaveLength(0);
    expect(r.notes).toEqual([]);
  });
  it('finds a picture of which only a part shows', async () => {
    const r = await save(await sample(), [{ id: 'a', type: 'erase', picture: true, color: '#ffffff', ...box, x: 60, y: 130, w: 50, h: 60 }]);
    expect(r.images).toHaveLength(0);
  });
  it('erases words for good', async () => {
    const r = await save(await sample(), [{ id: 'a', type: 'erase', color: '#ffffff', ...box, x: 30, y: 35, w: 200, h: 20 }]);
    expect(r.text).toBe(0);
    expect(r.images).toHaveLength(1);
    expect(r.notes).toEqual([]);
  });
  it('says so when part of a scan is only painted over', async () => {
    const r = await save(await sample(true), [{ id: 'a', type: 'erase', color: '#ffffff', ...box, x: 30, y: 35, w: 200, h: 20 }]);
    expect(r.images).toHaveLength(1);
    expect(r.notes).toEqual(['cover-only']);
  });
  it('replaces text and says nothing, as nothing is left of it', async () => {
    const r = await save(await sample(), [{ id: 'a', type: 'text', text: 'New', size: 12, color: '#000000', font: 'sans', ...box, x: 40, y: 38, w: 30, h: 14.4, replaces: { area: { x: 38, y: 36, w: 90, h: 18 }, cover: '#ffffff', was: 'Secret words' } }]);
    expect(r.text).toBe(3);
    expect(r.notes).toEqual([]);
  });
  it('erases words from a form that is filled in and locked at the same time', async () => {
    const doc = await PDFDocument.load(await sample());
    doc.getForm().createTextField('name').addToPage(doc.getPage(0), { x: 40, y: 100, width: 100, height: 20 });
    const r = await save(await doc.save(), [{ id: 'a', type: 'erase', color: '#ffffff', ...box, x: 30, y: 35, w: 200, h: 20 }], { name: 'Maya' }, true);
    expect(r.text).toBe(4);
    expect(r.notes).toEqual([]);
  });
});
