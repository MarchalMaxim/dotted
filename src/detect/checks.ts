/** Tick boxes and radio circles: small, hollow, closed outlines. */
import type { Blank, TextBox } from '../types.ts';
import type { Piece } from './components.ts';
import type { Paper } from './image.ts';
import type { Sheet } from './sheet.ts';

const RAYS = 32;

/** Decide whether a piece of print is an empty tick box. `mask` has 1 for print. */
export function asCheck(p: Piece, mask: Uint8Array, sheet: Sheet, paper: Paper, texts: TextBox[]): Blank | undefined {
  const { width: W, scale } = sheet.page;
  const w = p.x1 - p.x0, h = p.y1 - p.y0;
  if (w < 5.5 * scale || h < 5.5 * scale || w > 26 * scale || h > 26 * scale) return;
  if (w / h < 0.78 || w / h > 1.28 || p.area > w * h * (sheet.k.clean ? 0.6 : 0.74)) return;

  // Hollow in the middle.
  const ix = Math.round(w * 0.3), iy = Math.round(h * 0.3);
  let specks = 0, light = 0, n = 0;
  for (let y = p.y0 + iy; y < p.y1 - iy; y++) {
    for (let x = p.x0 + ix; x < p.x1 - ix; x++, n++) {
      specks += mask[y * W + x]!;
      light += sheet.k.lum[y * W + x]!;
    }
  }
  const cx = (p.x0 + p.x1) / 2, cy = (p.y0 + p.y1) / 2;
  const { c, ink } = sheet.k;
  if (specks > n * 0.02 || light / n < paper.at(cx, cy) - 60) return;

  // Walk outwards in all directions: every ray must meet the outline, and the
  // distances tell a square from a circle from a letter.
  let missed = 0, square = 0, circle = 0;
  const worst = [0, 0, 0, 0];
  for (let i = 0; i < RAYS; i++) {
    const t = (i + 0.5) / RAYS * 2 * Math.PI, dx = Math.cos(t) * w / 2, dy = Math.sin(t) * h / 2;
    let hit = 0;
    for (let f = 1; f > 0.3; f -= 0.04) {
      // From outside in along the square's own radius, so f = 1 is the square's edge.
      const m = f / Math.max(Math.abs(Math.cos(t)), Math.abs(Math.sin(t)));
      const x = Math.floor(cx + dx * m), y = Math.floor(cy + dy * m);
      if (x >= p.x0 && x < p.x1 && y >= p.y0 && y < p.y1 && c[y * W + x]! > ink * 0.6) { hit = f; break; }
    }
    if (!hit) { missed++; continue; }
    const round = Math.max(Math.abs(Math.cos(t)), Math.abs(Math.sin(t)));
    square += Math.abs(1 - hit);
    const q = Math.floor(i * 4 / RAYS);
    worst[q] = Math.max(worst[q]!, 1 - hit);
    circle += Math.abs(round - hit);
  }
  if (missed > 1) return;
  square /= RAYS; circle /= RAYS;
  const round = circle < square;
  if (Math.min(circle, square) > 0.075) return;
  // Square on one side and curved on the other is a D.
  if (!round && Math.max(...worst) - Math.min(...worst) > 0.13) return;

  const x0 = p.x0 / scale, y0 = p.y0 / scale, x1 = p.x1 / scale, y1 = p.y1 / scale;
  const sharp = !round && Math.max(...worst) < 0.09;
  if (!sharp && isLetter(texts, (x0 + x1) / 2, (y0 + y1) / 2)) return;
  // A ring this close to its neighbours is the letter O.
  if (round && (w < 6 * scale || inkBeside(p, mask, W, Math.round(Math.max(1.6 * scale, h * 0.22))))) return;
  const rect = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  return { kind: 'check', rect, size: Math.max(7, Math.min(14, rect.h)), ...(round ? { round: true } : {}) };
}

function inkBeside(p: Piece, mask: Uint8Array, W: number, reach: number): boolean {
  for (let y = p.y0 + ((p.y1 - p.y0) >> 2); y < p.y1; y++) {
    const o = y * W;
    for (let d = 1; d <= reach; d++) {
      if (p.x0 - 1 - d >= 0 && mask[o + p.x0 - 1 - d]) return true;
      if (p.x1 + d < W && mask[o + p.x1 + d]) return true;
    }
  }
  return false;
}

/** Letters here, before and after, by the text layer. */
export function insideWord(texts: TextBox[], x: number, y: number): boolean {
  return texts.some(t => {
    if (x < t.x || x > t.x + t.w || y < t.y || y > t.y + t.h) return false;
    const i = Math.floor((x - t.x) / t.w * t.str.length);
    return /^\p{L}{3}$/u.test(t.str.slice(Math.max(0, i - 1), i + 2));
  });
}

/** True when the text layer says there is a round letter inside a word here. */
function isLetter(texts: TextBox[], x: number, y: number): boolean {
  for (const t of texts) {
    if (x < t.x || x > t.x + t.w || y < t.y || y > t.y + t.h) continue;
    const s = t.str, i = Math.floor((x - t.x) / t.w * s.length);
    if (/[OQDCGo0-9ea][A-Za-z0-9]|[A-Za-z0-9][OQDCGo0-9ea]/.test(s.slice(Math.max(0, i - 2), i + 3))) return true;
    if (/[OQDCGoeabdpq0689]/.test(s.slice(Math.max(0, i - 1), i + 2))) return true;
  }
  return false;
}

/**
 * Three or more equal boxes in a row are cells for one character each
 * (dates, account numbers). Returns combs and the boxes left over.
 */
export function rowsOfBoxes(checks: Blank[], print: (x0: number, y0: number, x1: number, y1: number) => number): Blank[] {
  const left = [...checks].sort((a, b) => a.rect.x - b.rect.x), out: Blank[] = [];
  const used = new Set<Blank>();
  for (const first of left) {
    if (used.has(first)) continue;
    const row = [first];
    if (!first.round) {
      for (const c of left) {
        const last = row[row.length - 1]!.rect, gap = c.rect.x - last.x - last.w;
        if (c.round || used.has(c) || gap < -1.5 || gap > last.w * 0.65) continue;
        if (Math.abs(c.rect.y - last.y) > 1.2 || Math.abs(c.rect.w - last.w) > 1.2 || Math.abs(c.rect.h - last.h) > 1.2) continue;
        // Something printed between them: "Yes" and "No" boxes, not a comb.
        if (gap > 1 && print(last.x + last.w + 0.5, last.y, c.rect.x - 0.5, last.y + last.h)) continue;
        row.push(c);
      }
    }
    if (row.length < 3) continue;
    row.forEach(c => used.add(c));
    out.push(combOf(row.map(c => c.rect)));
  }
  return [...out, ...left.filter(c => !used.has(c))];
}

export function combOf(cells: { x: number; y: number; w: number; h: number }[]): Blank {
  const a = cells[0]!, z = cells[cells.length - 1]!;
  const edges = [a.x];
  for (let i = 1; i < cells.length; i++) edges.push((cells[i - 1]!.x + cells[i - 1]!.w + cells[i]!.x) / 2);
  edges.push(z.x + z.w);
  const y = Math.min(a.y, z.y), h = Math.max(a.y + a.h, z.y + z.h) - y;
  const pitch = (z.x + z.w - a.x) / cells.length;
  const size = Math.max(7, Math.min(14, h * 0.75, pitch * 1.2));
  return { kind: 'comb', rect: { x: a.x, y, w: z.x + z.w - a.x, h }, baseline: y + h / 2 + size * 0.35, size, cells: edges };
}
