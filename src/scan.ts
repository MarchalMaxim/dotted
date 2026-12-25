import type { GrayPage } from './detect/index.ts';
import type { Point, Rect } from './types.ts';

export interface ScannedWord { rect: Rect; baseline: number; size: number }

/** The word under a finger on a page that is only a picture, found from its pixels. */
export function wordAt(page: GrayPage, p: Point): ScannedWord | null {
  const { data, width, height, scale: k } = page;
  const cx = Math.round(p.x * k), cy = Math.round(p.y * k);
  const clampX = (v: number) => Math.max(0, Math.min(width, Math.round(v))), clampY = (v: number) => Math.max(0, Math.min(height, Math.round(v)));
  const x0 = clampX(cx - 34 * k), x1 = clampX(cx + 34 * k), y0 = clampY(cy - 24 * k), y1 = clampY(cy + 24 * k);
  if (x1 - x0 < 4 || y1 - y0 < 4) return null;

  const hist = new Uint32Array(32);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) hist[data[y * width + x] >> 3]++;
  const most = Math.max(...hist), at0 = hist.indexOf(most), paper = at0 * 8 + 4;
  // Words sit on plain paper; a photo has no colour that stands out like that.
  if (most + (hist[at0 - 1] ?? 0) + (hist[at0 + 1] ?? 0) < 0.45 * (x1 - x0) * (y1 - y0)) return null;
  const ink = (x: number, y: number) => paper - data[y * width + x] > 55;
  const row = (y: number, a: number, b: number) => { let n = 0; for (let x = a; x < b; x++) if (ink(x, y)) n++; return n; };

  // The line of text: a band of rows with ink, bounded by clear rows above and below.
  let mid = -1;
  for (let d = 0; d < 7 * k && mid < 0; d++) for (const y of [cy + d, cy - d]) if (y >= y0 && y < y1 && row(y, x0, x1)) { mid = y; break; }
  if (mid < 0) return null;
  let top = mid, bottom = mid;
  while (top > y0 && row(top - 1, x0, x1)) top--;
  while (bottom < y1 - 1 && row(bottom + 1, x0, x1)) bottom++;
  const tall = bottom - top + 1;
  if (tall < 3.5 * k || tall > 34 * k || top === y0 || bottom === y1 - 1) return null;

  // The word: outwards from the finger until a gap as wide as a space.
  const col = (x: number) => { for (let y = top; y <= bottom; y++) if (ink(x, y)) return true; return false; };
  let at = -1;
  for (let d = 0; d < 9 * k && at < 0; d++) for (const x of [cx + d, cx - d]) if (x >= 0 && x < width && col(x)) { at = x; break; }
  if (at < 0) return null;
  const space = Math.max(2, tall * 0.24);
  const edge = (dir: 1 | -1) => {
    let last = at;
    for (let x = at, clear = 0; x >= 0 && x < width && clear < space; x += dir) { if (col(x)) { last = x; clear = 0; } else clear++; }
    return last;
  };
  const left = edge(-1), right = edge(1) + 1;
  // Rules and frames are not words.
  if (right - left > 260 * k || row(mid, left, right) > 0.97 * (right - left) && right - left > 20 * k) return null;

  // The baseline is where the weight of the line ends; below it are only descenders.
  let widest = 0;
  for (let y = top; y <= bottom; y++) widest = Math.max(widest, row(y, x0, x1));
  let base = bottom;
  while (base > top && row(base, x0, x1) < widest * 0.38) base--;
  const size = Math.max(5, Math.min(40, (base + 1 - top) / k / 0.73));
  const pad = 0.8;
  return {
    rect: { x: left / k - pad, y: top / k - pad, w: (right - left) / k + 2 * pad, h: tall / k + 2 * pad },
    baseline: (base + 1) / k, size: Math.round(size * 2) / 2,
  };
}
