/**
 * The last word on every candidate. Paper is full of empty space, and most of
 * it is not waiting for an answer: a blank has to lie on plain paper and there
 * has to be something printed that asks for it.
 */
import type { Blank, Rect, TextBox } from '../types.ts';
import { overlap } from '../geometry.ts';
import type { Paper } from './image.ts';
import type { Sheet } from './sheet.ts';

export interface Page { sheet: Sheet; paper: Paper; texts: TextBox[]; body: number }

/** Keep the blanks that something on the page asks for. */
export function plausible(all: Blank[], page: Page): Blank[] {
  if (isPicture(page)) return [];
  const drawing = drawingFrame(page), marks = all.filter(b => b.kind === 'check').map(b => b.rect);
  const plain = all.filter(b => onPaper(b, page) && !(drawing && b.kind === 'box'));
  const asked = new Set<Blank>();
  const queue = plain.filter(b => labelled(b, page, marks));
  // Rows below and cells to the right share the label of the first one.
  while (queue.length) {
    const b = queue.pop()!;
    if (asked.has(b)) continue;
    asked.add(b);
    for (const o of plain) if (!asked.has(o) && follows(b, o)) queue.push(o);
  }
  const kept = plain.filter(b => asked.has(b));
  // Hundreds of little boxes and not a word: a pattern.
  if (!page.texts.length && kept.length > 150 && marks.length > kept.length * 0.8) return [];
  return isGrid(kept) ? [] : kept;
}

function follows(b: Blank, o: Blank): boolean {
  const p = b.rect, q = o.rect;
  if ((b.kind === 'check') !== (o.kind === 'check')) return false;
  const down = q.y - p.y - p.h, right = q.x - p.x - p.w;
  if (Math.abs(p.x - q.x) < 8 && down > -4 && down < Math.max(22, Math.min(p.h, 40)) && q.w > p.w * 0.3) return true;
  if (Math.abs(p.y + p.h - q.y - q.h) >= 4) return false;
  // Cells of one table row vouch for each other in both directions.
  const left = p.x - q.x - q.w;
  return right > -2 && right < (b.kind === 'check' ? 90 : 14) || (b.kind === 'box' && o.kind === 'box' && left > -2 && left < 8);
}

/** Even, light ground: no photograph, no grey bar, no edge of a panel running through it. */
function onPaper(b: Blank, { sheet, paper }: Page): boolean {
  const { width: W, height: H, scale } = sheet.page, { lum, clean, ink } = sheet.k, r = b.rect, hist = new Uint16Array(256);
  const inset = b.kind === 'check' ? 0.28 : 0.12;
  const side = b.kind === 'check' ? inset : inset / 2, line = b.kind === 'line';
  // Close above the rule but clear of it, and only where the writing begins: a scanned rule climbs or falls over its length.
  const top = line ? r.y + Math.max(0, r.h - 9) : r.y, tall = r.y + r.h - top - (line ? 1.5 : 0), wide = line ? Math.min(r.w, 80) : r.w;
  let n = 0;
  for (let j = 0; j < 9; j++) {
    const y = Math.min(H - 1, Math.max(0, Math.round((top + tall * (inset + (1 - 2 * inset) * j / 8)) * scale)));
    for (let i = 0; i < 40; i++, n++) {
      const x = Math.min(W - 1, Math.max(0, Math.round((r.x + wide * (side + (1 - 2 * side) * i / 39)) * scale)));
      hist[lum[y * W + x]!]!++;
    }
  }
  const at = (q: number) => {
    let v = 0;
    for (let seen = 0; v < 255 && (seen += hist[v]!) <= n * q; v++);
    return v;
  };
  // Edges of the cells of a comb run through the samples; elsewhere there is next to nothing.
  const low = at(b.kind === 'comb' ? 0.4 : 0.08), mid = at(0.5), high = at(0.95);
  if (high - low > (clean ? 14 : Math.max(24, ink))) return false;
  return mid > 120 && mid > paper.at((r.x + Math.min(r.w / 2, 40)) * scale, (r.y + r.h / 2) * scale) - 48;
}

/** Print that reads as words rather than as a drawing. Without a text layer any print will do. */
function words(page: Page, r: Rect): boolean {
  if (page.sheet.ink(r.x, r.y, r.x + r.w, r.y + r.h) < 5) return false;
  return !page.texts.length || page.texts.some(t => t.x < r.x + r.w && t.x + t.w > r.x && t.y + t.h * 0.2 < r.y + r.h && t.y + t.h * 0.8 > r.y && /\p{L}{2}|^\W*\w{1,3}\W*$|[$€£#%+=(:?]/u.test(t.str));
}

function labelled(b: Blank, page: Page, marks: Rect[]): boolean {
  const { x, y, w, h } = b.rect, { sheet } = page, foot = y + h;
  if (b.kind === 'check') {
    // The next box along is no label.
    const says = (r: Rect) => words(page, r) && !marks.some(m => m !== b.rect && overlap(m, r) > m.w * m.h * 0.4);
    if (says({ x: x + w + 0.5, y: y - 2, w: 34, h: h + 4 }) || says({ x: x - 40, y: y - 2, w: 39, h: h + 4 }) ||
      says({ x: x - 14, y: y - 16, w: w + 28, h: 14 }) || says({ x: x - 14, y: foot + 2, w: w + 28, h: 14 })) return true;
    if (!page.texts.length) return false;
  }
  // On the same line, to the left; columns of labels may stand well away.
  const top = Math.max(y, foot - 34);
  // The side of the box itself may still be there.
  let gap = b.kind === 'box' ? 3 : 0;
  while (gap < 180 && x - gap > 0 && !sheet.ink(x - gap - 1, top, x - gap, foot)) gap++;
  if (words(page, { x: x - gap - 30, y: top, w: 30, h: foot - top })) return true;
  if (words(page, { x: x + w, y: top, w: 16, h: foot - top })) return true;
  const over = b.kind === 'line' ? 34 : 18;
  return words(page, { x: x - 3, y: y - over, w: Math.min(w, 200) + 6, h: over }) || words(page, { x, y: foot + 1.5, w, h: 13 });
}

/** A photograph or a pattern fills most of the page. */
function isPicture({ sheet, paper }: Page): boolean {
  const { width: W, height: H, scale } = sheet.page, { lum, c, ink } = sheet.k, step = Math.round(5 * scale);
  let n = 0, plain = 0;
  for (let y = step; y < H; y += step) {
    for (let x = step + (y % 3); x < W; x += step, n++) if (c[y * W + x]! < ink && lum[y * W + x]! > paper.at(x, y) - 50 && lum[y * W + x]! > 110) plain++;
  }
  return plain < n * 0.5;
}

/** A technical drawing: one nearly empty frame around most of the page, with its details in a corner. */
function drawingFrame({ sheet }: Page): boolean {
  return sheet.regions.some(r => r.x0 > 3 && r.y0 > 3 && r.x1 < sheet.w - 3 && r.y1 < sheet.h - 3 &&
    r.x1 - r.x0 > sheet.w * 0.75 && r.y1 - r.y0 > sheet.h * 0.75 && r.area > sheet.w * sheet.h * 0.55 &&
    sheet.ink(r.x0, r.y0, r.x1, r.y0 + (r.y1 - r.y0) * 0.7) < r.area * 0.7 * 0.03);
}

/** Squared paper, or a sheet of thumbnails. */
function isGrid(all: Blank[]): boolean {
  const combs = all.filter(b => b.kind === 'comb');
  if (combs.length < 12) return false;
  const pitch = (b: Blank) => b.rect.w / (b.cells!.length - 1), p = pitch(combs[combs.length >> 1]!);
  return combs.filter(b => Math.abs(pitch(b) - p) < 0.7).length > combs.length * 0.9 && combs.length > all.length * 0.35;
}
