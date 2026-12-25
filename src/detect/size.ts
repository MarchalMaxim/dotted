/** How large the ordinary text on a page is. */
import type { TextBox } from '../types.ts';
import { clamp } from '../geometry.ts';
import type { Piece } from './components.ts';

/** Typical body text size on the page. */
export function bodySize(texts: TextBox[]): number {
  const sized = texts.filter(t => t.size > 0 && t.str.trim()).sort((a, b) => a.size - b.size);
  let total = 0;
  for (const t of sized) total += t.str.length;
  let seen = 0;
  for (const t of sized) if ((seen += t.str.length) >= total / 2) return clamp(t.size, 8, 14);
  return 11;
}

/** Without a text layer, the height of the letters has to do. */
export function bodySizeFromPrint(pieces: Piece[], scale: number): number {
  const heights: number[] = [];
  for (const p of pieces) {
    const h = (p.y1 - p.y0) / scale, w = (p.x1 - p.x0) / scale;
    if (h > 3 && h < 14 && w > 1.5 && w < 14) heights.push(h);
  }
  if (heights.length < 30) return 11;
  heights.sort((a, b) => a - b);
  // Most letters are as tall as an x, about half the type size.
  return clamp(heights[heights.length >> 1]! / 0.56, 8, 14);
}
