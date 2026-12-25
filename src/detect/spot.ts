/** Where to start writing after a tap on a place without a detected blank. */
import type { Point, TextBox } from '../types.ts';
import { clamp } from '../geometry.ts';
import type { GrayPage } from './image.ts';
import { bodySize } from './size.ts';

const GAP = 3;

/**
 * Line up with printed text if the tap is roughly on its line, and do not start
 * on top of print. Otherwise write exactly where the finger was.
 */
export function freeSpot(page: GrayPage, texts: TextBox[], p: Point): { x: number; baseline: number; size: number } {
  const body = bodySize(texts), row = printedRow(page, p, body);
  let size = body, baseline = p.y + body * 0.35;

  // The closest text on this line sets the size, and the baseline if the picture does not show it.
  let near: TextBox | undefined, least = Infinity;
  for (const t of texts) {
    if (!t.str.trim() || t.h > 40) continue;
    const off = Math.abs(t.y + t.h / 2 - p.y);
    if (off > Math.max(t.h, t.size) * 0.75) continue;
    const d = Math.max(t.x - p.x, 0, p.x - t.x - t.w) + off * 4;
    if (d < least) { least = d; near = t; }
  }
  if (near) {
    size = clamp(near.size || body, 8, 14);
    baseline = near.y + near.h * 0.8;
  }
  if (row && (!near || Math.abs(row.baseline - baseline) < size * 0.5)) baseline = row.baseline;

  const x = clearOfPrint(page, p.x, baseline, size);
  return { x, baseline, size };
}

/** Ink test against the brightest paper around the tap. */
function inkTest(page: GrayPage, x0: number, y0: number, x1: number, y1: number) {
  const { data, width: W } = page, hist = new Uint32Array(256);
  let n = 0;
  for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 3, n++) hist[data[y * W + x]!]!++;
  let paper = 255;
  for (let seen = 0; paper > 0 && (seen += hist[paper]!) < n * 0.3; paper--);
  const limit = paper - 60;
  return (x: number, y: number) => data[y * W + x]! < limit;
}

/**
 * The baseline of printed text level with the tap, read from the picture: the
 * lowest row with much ink before it drops off (descenders are sparse).
 */
function printedRow(page: GrayPage, p: Point, body: number): { baseline: number } | undefined {
  const { width: W, height: H, scale: s } = page;
  const x0 = clamp(Math.round((p.x - 160) * s), 0, W), x1 = clamp(Math.round((p.x + 160) * s), 0, W);
  const y0 = clamp(Math.round((p.y - body * 1.3) * s), 0, H), y1 = clamp(Math.round((p.y + body * 1.5) * s), 0, H);
  if (x1 - x0 < 4 || y1 - y0 < 4) return;
  const ink = inkTest(page, x0, y0, x1, y1), rows = new Float32Array(y1 - y0);
  let most = 0;
  for (let y = y0; y < y1; y++) {
    let n = 0, run = 0;
    for (let x = x0; x < x1; x++) {
      if (ink(x, y)) { n++; run++; continue; }
      // A long run is a rule, not letters.
      if (run > 12 * s) n -= run;
      run = 0;
    }
    if (run > 12 * s) n -= run;
    rows[y - y0] = n;
    if (n > most) most = n;
  }
  if (most < 3 * s) return;
  let best: number | undefined;
  for (let i = 1; i < rows.length; i++) {
    if (rows[i - 1]! >= most * 0.35 && rows[i]! < most * 0.35 && rows[i]! < rows[i - 1]! * 0.6) {
      const y = (y0 + i) / s;
      // The tap should be within the height of that line.
      if (p.y > y + body * 0.35 || p.y < y - body * 1.05) continue;
      if (best === undefined || Math.abs(y - body * 0.35 - p.y) < Math.abs(best - body * 0.35 - p.y)) best = y;
    }
  }
  return best === undefined ? undefined : { baseline: best };
}

/** Move right, past any word the tap landed on. */
function clearOfPrint(page: GrayPage, x: number, baseline: number, size: number): number {
  const { width: W, height: H, scale: s } = page;
  const y0 = clamp(Math.round((baseline - size * 0.65) * s), 0, H - 1), y1 = clamp(Math.round((baseline - 0.5) * s), 0, H);
  const from = clamp(Math.round((x - 2) * s), 0, W - 1);
  if (y1 <= y0) return x;
  const ink = inkTest(page, Math.max(0, from - 40), Math.max(0, y0 - 20), Math.min(W, from + 200), Math.min(H, y1 + 20));
  const column = (c: number) => {
    let n = 0;
    for (let y = y0; y < y1; y++) if (ink(c, y)) n++;
    return n > 0;
  };
  // Free from just before the tap for the width of a letter: stay.
  let last = -1;
  for (let c = from; c < Math.min(W, from + Math.round(size * 0.8 * s)); c++) if (column(c)) last = c;
  if (last < 0) return x;
  // Follow the words, whose gaps are narrow, to the end of the printed run.
  const gap = Math.round(size * 0.6 * s);
  for (let c = last; c < W && c - last <= gap; c++) if (column(c)) last = c;
  const after = last / s + GAP;
  return after < W / s - size ? after : x;
}
