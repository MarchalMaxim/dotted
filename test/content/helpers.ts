import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDict, PDFDocument, PDFName, type PDFPage, type PDFRef } from '@cantoo/pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect } from 'vitest';
import { listGlyphs, removeGlyphs, type Glyph } from '../../src/content/index.ts';
import type { Rect } from '../../src/types.ts';

export type Doc = PDFDocument;
/** Anything `context.obj` takes; its own types do not allow objects nested in objects. */
type Literal = unknown;

export const fixture = (name: string) => readFileSync(new URL(`../fixtures/content/${name}`, import.meta.url));
export const load = (bytes: Uint8Array) => PDFDocument.load(bytes, { updateMetadata: false });

/** Registers any object, for a reference to it. */
export const add = (doc: Doc, literal: Literal): PDFRef => doc.context.register(doc.context.obj(literal as never));
export const stream = (doc: Doc, content: string | Uint8Array, dict: Record<string, Literal> = {}): PDFRef =>
  doc.context.register(doc.context.flateStream(typeof content === 'string' ? Buffer.from(content, 'latin1') : content, dict as never));

export const standard = (name: string) =>
  ({ Type: 'Font', Subtype: 'Type1', BaseFont: name, Encoding: 'WinAnsiEncoding' });

/** A 400 × 300 page with raw content streams. `F1` is Helvetica unless told otherwise. */
export function rawPage(doc: Doc, content: string | string[], resources: Record<string, Literal> = {}): PDFPage {
  const page = doc.addPage([400, 300]);
  const parts = [content].flat().map(c => stream(doc, c));
  page.node.set(PDFName.Contents, Array.isArray(content) ? doc.context.obj(parts as never) : parts[0]!);
  page.node.set(PDFName.Resources, doc.context.obj({ Font: { F1: standard('Helvetica') }, ...resources } as never));
  return page;
}

export const textOf = (glyphs: Glyph[]) => glyphs.map(g => g.text).join('');

/** Areas that cover each occurrence of `word` in the page's glyphs, tightly, so that neighbours are safe. */
export function areasOf(doc: Doc, page: PDFPage, word: string): Rect[] {
  const { glyphs } = listGlyphs(doc, page);
  const all = textOf(glyphs), areas: Rect[] = [];
  expect(glyphs.every(g => g.text.length === 1)).toBe(true);
  for (let at = all.indexOf(word); at >= 0; at = all.indexOf(word, at + 1)) {
    for (const { center } of glyphs.slice(at, at + word.length)) {
      areas.push({ x: center.x - 0.1, y: center.y - 0.1, w: 0.2, h: 0.2 });
    }
  }
  expect(areas.length).toBeGreaterThan(0);
  return areas;
}

interface Item { str: string; x: number; y: number; transform: number[] }

export async function pdfjsItems(bytes: Uint8Array, pageNumber = 1): Promise<Item[]> {
  const pdf = await getDocument({
    data: Uint8Array.from(bytes), verbosity: 0, standardFontDataUrl: 'node_modules/pdfjs-dist/standard_fonts/',
    cMapUrl: 'node_modules/pdfjs-dist/cmaps/', cMapPacked: true,
  }).promise;
  const { items } = await (await pdf.getPage(pageNumber)).getTextContent({ disableNormalization: true });
  const out = items.flatMap(i => ('str' in i && i.str.trim()
    ? [{ str: i.str, x: i.transform[4] as number, y: i.transform[5] as number, transform: i.transform as number[] }] : []));
  await pdf.loadingTask.destroy();
  return out;
}

const has = (tool: string) => {
  try { execFileSync(tool, ['-v'], { stdio: 'ignore' }); return true; } catch { return false; }
};
export const poppler = has('pdftotext') && has('pdftoppm');

function withFile<T>(bytes: Uint8Array, use: (path: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'content-'));
  try {
    writeFileSync(join(dir, 'x.pdf'), bytes);
    return use(join(dir, 'x.pdf'));
  } finally { rmSync(dir, { recursive: true }); }
}
const tool = (name: string, ...args: string[]) =>
  execFileSync(name, args, { maxBuffer: 1e8, stdio: ['ignore', 'pipe', 'ignore'] });

export interface Word { text: string; x: number; y: number; X: number; Y: number }
export const popplerWords = (bytes: Uint8Array, page = 1): Word[] => withFile(bytes, path =>
  [...tool('pdftotext', '-bbox', '-f', `${page}`, '-l', `${page}`, path, '-').toString()
    .matchAll(/xMin="(.+?)" yMin="(.+?)" xMax="(.+?)" yMax="(.+?)">(.*)<\/word/g)]
    .map(m => ({ x: +m[1]!, y: +m[2]!, X: +m[3]!, Y: +m[4]!, text: m[5]! })));

export const popplerText = (bytes: Uint8Array, page = 1) => withFile(bytes, path =>
  tool('pdftotext', '-raw', '-f', `${page}`, '-l', `${page}`, path, '-').toString());

export const render = (bytes: Uint8Array, page = 1) => withFile(bytes, path => {
  const data = tool('pdftoppm', '-gray', '-r', '144', '-f', `${page}`, '-l', `${page}`, path);
  const [header, w, h] = /^P5\s+(\d+)\s+(\d+)\s+\d+\s/.exec(data.subarray(0, 40).toString('latin1'))!;
  return { w: +w!, h: +h!, pixels: data.subarray(header.length) };
});

/** Pixels that differ, inside and outside boxes around the removed glyphs. */
export function renderDiff(before: Uint8Array, after: Uint8Array, gone: Glyph[], pageHeight: number, page = 1) {
  const a = render(before, page), b = render(after, page);
  expect([b.w, b.h]).toEqual([a.w, a.h]);
  let inside = 0, outside = 0;
  // Poppler places glyphs to a quarter of a pixel, so one on the edge may tip over. Accept a value found next door.
  const nextDoor = (p: Uint8Array, q: Uint8Array, i: number) =>
    [-a.w - 1, -a.w, -a.w + 1, -1, 1, a.w - 1, a.w, a.w + 1].some(d => Math.abs(p[i]! - (q[i + d] ?? 999)) <= 48);
  for (let i = 0; i < a.pixels.length; i++) {
    if (Math.abs(a.pixels[i]! - b.pixels[i]!) <= 16) continue;
    if (nextDoor(a.pixels, b.pixels, i) && nextDoor(b.pixels, a.pixels, i)) continue;
    const x = (i % a.w) / 2, y = pageHeight - Math.floor(i / a.w) / 2;
    const near = gone.some(({ rect: r, size }) => {
      const pad = size * 0.3 + 1;
      return x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad;
    });
    if (near) inside++; else outside++;
  }
  return { inside, outside };
}

/** Where a glyph sits on its baseline, for upright horizontal text. */
export const origin = (g: Glyph) => ({ x: g.rect.x, y: g.rect.y + 0.2 * g.size });

/**
 * Removes glyphs, saves, and checks with pdf.js and poppler that they are gone
 * and that nothing else changed or moved. Returns the reopened document.
 */
export async function removeAndCheck(
  doc: Doc, index: number, areas: Rect[] | string,
  { upright = true, visible = true }: { upright?: boolean; visible?: boolean } = {},
) {
  const page = doc.getPage(index), number = index + 1;
  const rects = typeof areas === 'string' ? areasOf(doc, page, areas) : areas;
  const before = await doc.save();
  const old = listGlyphs(doc, page);
  expect(old.complete).toBe(true);
  const hit = (g: Glyph) => rects.some(r =>
    g.center.x >= r.x && g.center.x <= r.x + r.w && g.center.y >= r.y && g.center.y <= r.y + r.h);
  const gone = old.glyphs.filter(hit), left = old.glyphs.filter(g => !hit(g));

  expect(removeGlyphs(doc, page, rects)).toEqual({ removed: gone.length, complete: true });
  const after = await doc.save();
  const reopened = await load(after);

  // Our own reading of the result: the same glyphs in the same places.
  const now = listGlyphs(reopened, reopened.getPage(index));
  expect(now.complete).toBe(true);
  expect(textOf(now.glyphs)).toBe(textOf(left));
  now.glyphs.forEach((g, i) => {
    expect(Math.hypot(g.center.x - left[i]!.center.x, g.center.y - left[i]!.center.y)).toBeLessThan(0.01);
  });

  // pdf.js: what it saw before matches the glyph list, and so does what it sees now.
  const squash = (s: string) => s.replace(/\s/g, '');
  const itemsBefore = await pdfjsItems(before, number), itemsAfter = await pdfjsItems(after, number);
  expect(squash(itemsBefore.map(i => i.str).join(''))).toBe(squash(textOf(old.glyphs)));
  expect(squash(itemsAfter.map(i => i.str).join(''))).toBe(squash(textOf(left)));
  if (upright) {
    for (const [items, glyphs] of [[itemsBefore, old.glyphs], [itemsAfter, left]] as const) {
      for (const item of items) {
        const off = Math.min(...glyphs.map(g => Math.hypot(origin(g).x - item.x, origin(g).y - item.y)));
        expect(off, `position of "${item.str}"`).toBeLessThan(0.05);
      }
    }
  }

  if (poppler) {
    const words = popplerWords(after, number), height = page.getHeight();
    const clear = (w: Word) => !gone.some(({ rect: r }) =>
      w.x < r.x + r.w + 1 && w.X > r.x - 1 && height - w.Y < r.y + r.h && height - w.y > r.y);
    for (const w of popplerWords(before, number).filter(clear)) {
      expect(words.some(v => v.text === w.text && Math.abs(v.x - w.x) < 0.05 && Math.abs(v.y - w.y) < 0.05), w.text).toBe(true);
    }
    const diff = renderDiff(before, after, gone, height, number);
    expect(diff.outside).toBe(0);
    if (visible) expect(diff.inside).toBeGreaterThan(0);
  }
  return { doc: reopened, before, after, gone, left };
}

/** Everything in the file, decoded, to look for text that should not be there any more. */
export async function allStreams(bytes: Uint8Array): Promise<string> {
  const doc = await load(bytes);
  const { decodePDFRawStream, PDFRawStream } = await import('@cantoo/pdf-lib');
  return doc.context.enumerateIndirectObjects().map(([, o]) => {
    if (!(o instanceof PDFRawStream)) return o instanceof PDFDict ? o.toString() : '';
    try { return Buffer.from(decodePDFRawStream(o).decode()).toString('latin1'); } catch { return ''; }
  }).join('\n');
}
