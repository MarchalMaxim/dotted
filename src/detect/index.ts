/**
 * Finds the places to write on a page that has no form fields, from its picture.
 *
 * Pixels -> local contrast -> straight rules -> the cells between them -> small
 * outlines and dotted leaders -> a judgement on which of all these are blanks.
 * Pure functions only: this runs in a worker and in tests.
 */
import type { Blank, Point, Rect, TextBox } from '../types.ts';
import { overlap } from '../geometry.ts';
import { cellBlanks, findCells } from './cells.ts';
import { asCheck, rowsOfBoxes } from './checks.ts';
import { components, type Piece } from './components.ts';
import { plausible } from './evidence.ts';
import { contrast, Paper, type Contrast, type GrayPage } from './image.ts';
import { findLeaders, lineBlanks, tickedLines } from './lines.ts';
import { horizontalRules, isStep, joinEnds, pageSkew, paleRules, posAt, turned, verticalRules, type Rule } from './rules.ts';
import { bodySize, bodySizeFromPrint } from './size.ts';
import { blankBack, straighten, textsUpright } from './straighten.ts';
import { H_BAR, Sheet, V_BAR } from './sheet.ts';

export { toGray, type GrayPage } from './image.ts';
export { bodySize } from './size.ts';
export { freeSpot } from './spot.ts';

/** Blanks in reading order. */
export function detectBlanks(page: GrayPage, texts: TextBox[]): Blank[] {
  return readingOrder(detect(page, texts.filter(t => t.str.trim()), true));
}

function detect(page: GrayPage, words: TextBox[], mayTurn: boolean): Blank[] {
  const { width: W, height: H, scale } = page;
  if (W < 20 || H < 20) return [];
  const k = contrast(page), paper = new Paper(k, W, H, scale), sheet = new Sheet(page, k);

  let across = horizontalRules(k, W, H, scale);
  if (!k.clean) across = joinEnds([...across, ...paleRules(k.lum, W, H, scale)], scale, 5);
  const skew = pageSkew(across, scale);
  if (mayTurn && !k.clean && Math.abs(skew) > 0.003) {
    return detect(straighten(page, skew), textsUpright(words, page, skew), false).map(b => blankBack(b, page, skew));
  }
  let down = verticalRules(k, W, H, scale);
  if (!k.clean) down = joinEnds([...down, ...paleRules(turned(k.lum, W, H), H, W, scale)], scale, 5);
  for (const r of across) if (!r.slope && r.b - r.a > 12 * scale) r.slope = skew;
  // Thick and short is a stroke of a large letter.
  const stroke = (r: Rule) => r.b - r.a < 22 * scale && r.thick > (r.b - r.a) / 8 && r.thick > 1.4 * scale;
  const h = across.filter(r => r.b - r.a >= 9.5 * scale && !stroke(r));
  for (const r of h) {
    sheet.drawRule(r, H_BAR);
    r.step = isStep(r, k.lum, W, H, scale);
  }
  // Dividers are long, or join two rules, or stand on one and are taller than letters.
  const v = down.filter(r => {
    const len = (r.b - r.a) / scale;
    if (stroke(r)) return false;
    if (len >= 22) return true;
    const x = Math.round(r.at / scale - 0.5);
    const top = sheet.hasBar(x, Math.round(r.a / scale - 0.5), H_BAR, 1), foot = sheet.hasBar(x, Math.round(r.b / scale - 0.5), H_BAR, 1);
    return (top && foot) || ((top || foot) && len >= 9.3 && standsAlone(k, W, r, scale));
  });

  // What is left once the rules are gone is print.
  const mask = printMask(k, paper, W, H);
  for (const r of h) if (r.b - r.a >= 27 * scale) wipe(mask, k, W, H, r, false);
  for (const r of v) if (r.b - r.a >= 27 * scale) wipe(mask, k, W, H, r, true);
  let pieces = components(mask, W, H);
  if (!k.clean) pieces = pieces.filter(p => !sweepSpeck(p, mask, W, scale));
  const body = words.length ? bodySize(words) : bodySizeFromPrint(pieces, scale);

  const checks: Blank[] = [];
  for (const p of pieces) {
    const c = asCheck(p, mask, sheet, paper, words);
    if (c) checks.push(c);
  }
  // The sides of a tick box are not dividers.
  const ofCheck = (r: Rule, vertical: boolean) => checks.some(({ rect: q }) => {
    const mid = r.at / scale, a = r.a / scale, b = r.b / scale;
    return vertical
      ? mid > q.x - 1 && mid < q.x + q.w + 1 && a > q.y - 2 && b < q.y + q.h + 2
      : mid > q.y - 1 && mid < q.y + q.h + 1 && a > q.x - 2 && b < q.x + q.w + 2;
  });
  sheet.bars.fill(0);
  for (const r of h) if (!ofCheck(r, false)) sheet.drawRule(r, H_BAR);
  for (const r of v) if (!ofCheck(r, true)) sheet.drawRule(r, V_BAR);
  closeCorners(sheet, h, v);
  // Short rules survive in the mask for the outlines above; now they go too.
  for (const r of h) if (r.b - r.a < 27 * scale) wipe(mask, k, W, H, r, false);
  for (const r of v) if (r.b - r.a < 27 * scale && r.b - r.a > 12 * scale) wipe(mask, k, W, H, r, true);
  const leaders = findLeaders(pieces, scale);
  for (const r of leaders) wipe(mask, k, W, H, r, false);
  // Dotted dividers going down are guides within a field, not walls.
  const onSide = pieces.map(p => ({ x0: p.y0, x1: p.y1, y0: p.x0, y1: p.x1, area: p.area }));
  for (const r of findLeaders(onSide, scale, 3, 5)) wipe(mask, k, W, H, r, true);
  sheet.setPrint(mask);
  sheet.findRegions();

  const cells = findCells(sheet, skew, paper, words, checks, h.filter(r => !r.step));
  const boxes = cellBlanks(sheet, cells, body, words);
  const { lines, charts } = lineBlanks({ sheet, rules: [...h.filter(r => !r.step && !ofCheck(r, false)), ...joinEnds(leaders, scale, 8)], cells, texts: words, body });
  const marks = rowsOfBoxes(checks, (x0, y0, x1, y1) => sheet.ink(x0, y0, x1, y1));
  const combs = tickedLines(sheet, h.filter(r => !r.step), body);
  const inChart = (r: Rect) => charts.some(c => overlap(c, r) > r.w * r.h * 0.5);
  const found = settle([...marks, ...boxes.filter(b => b.kind === 'comb'), ...combs, ...boxes.filter(b => !inChart(b.rect)), ...lines]);
  return plausible(found, { sheet, paper, texts: words, body });
}

function printMask(k: Contrast, paper: Paper, W: number, H: number): Uint8Array {
  const { c, lum, ink } = k, mask = new Uint8Array(W * H);
  // Local contrast sees only the edges of anything thicker than a pen stroke, so solid black is added by brightness.
  const T = 32;
  for (let ty = 0; ty < H; ty += T) {
    for (let tx = 0; tx < W; tx += T) {
      const black = paper.at(tx + T / 2, ty + T / 2) * 0.5, xe = Math.min(W, tx + T);
      for (let y = ty; y < Math.min(H, ty + T); y++) {
        for (let i = y * W + tx, e = y * W + xe; i < e; i++) if (c[i]! > ink || lum[i]! < black) mask[i] = 1;
      }
    }
  }
  return mask;
}

/** Dirt of a pixel or two would otherwise break up free space. */
function sweepSpeck(p: Piece, mask: Uint8Array, W: number, scale: number): boolean {
  if (Math.max(p.x1 - p.x0, p.y1 - p.y0) > 1.5 * scale || p.area > scale * scale) return false;
  for (let y = p.y0; y < p.y1; y++) mask.fill(0, y * W + p.x0, y * W + p.x1);
  return true;
}

/** Join the sides of frames with rounded or cut corners, where the straight parts stop short of each other. */
function closeCorners(sheet: Sheet, across: Rule[], down: Rule[]): void {
  const { width: W, height: H, scale } = sheet.page, { c, faint } = sheet.k, reach = 10;
  /** Anything drawn near this point? */
  const drawn = (x: number, y: number, r: number) => {
    for (let j = Math.max(0, Math.round((y - r) * scale)); j <= Math.min(H - 1, (y + r) * scale); j++) {
      for (let i = Math.max(0, Math.round((x - r) * scale)); i <= Math.min(W - 1, (x + r) * scale); i++) if (c[j * W + i]! > faint) return true;
    }
    return false;
  };
  for (const h of across) {
    for (const [x, out] of [[h.a / scale, -1], [h.b / scale, 1]] as const) {
      const y = posAt(h, x * scale) / scale;
      if (sheet.hasBar(Math.floor(x), Math.floor(y), V_BAR, 1)) continue;
      for (const v of down) {
        const vx = v.at / scale, dx = (vx - x) * out;
        if (dx < 1.2 || dx > reach) continue;
        for (const [vy, dir] of [[v.a / scale, 1], [v.b / scale, -1]] as const) {
          const dy = (vy - y) * dir;
          // A corner is about as wide as it is high, and there is a curve in it.
          if (dy < 1.2 || dy > reach || dx > dy * 2 || dy > dx * 2) continue;
          const mx = x + (vx - x) * 0.6, my = y + (vy - y) * 0.4;
          if (drawn(mx, my, Math.max(1, Math.min(dx, dy) * 0.2))) sheet.drawCorner(x, y, vx, vy);
        }
      }
    }
  }
}

/** Free on at least one side all along, as the stem of a letter hardly ever is. */
function standsAlone(k: Contrast, W: number, r: Rule, scale: number): boolean {
  const near = r.thick / 2 + 1.5, far = near + 4 * scale;
  let left = 0, right = 0;
  for (let y = r.a; y < r.b; y++) {
    const x = posAt(r, y), o = y * W;
    for (let d = near; d < far; d++) if (k.c[o + Math.max(0, Math.round(x - d))]! > k.ink) { left++; break; }
    for (let d = near; d < far; d++) if (k.c[o + Math.min(W - 1, Math.round(x + d))]! > k.ink) { right++; break; }
  }
  // The rule it stands on accounts for a few rows.
  return Math.min(left, right) < (r.b - r.a) * 0.1 + 4;
}

/** Remove a rule from the print mask, but not darker print or outlines lying on top of it. */
function wipe(mask: Uint8Array, k: Contrast, W: number, H: number, r: Rule, vertical: boolean): void {
  const half = r.thick / 2 + 1.2, most = r.dark * 2 + 20;
  for (let s = Math.max(0, r.a - 1); s <= r.b; s++) {
    const p = posAt(r, s);
    for (let q = Math.max(0, Math.round(p - half)); q < p + half; q++) {
      if (q >= (vertical ? W : H) || s >= (vertical ? H : W)) break;
      const i = vertical ? s * W + q : q * W + s;
      if (k.c[i]! <= most) mask[i] = 0;
    }
  }
}

/** Where two findings cover the same paper, keep the more specific one (they come in that order). */
function settle(all: Blank[]): Blank[] {
  const out: Blank[] = [];
  for (const b of all) {
    const area = b.rect.w * b.rect.h;
    if (!out.some(o => o === b || overlap(o.rect, b.rect) > 0.4 * Math.min(area, o.rect.w * o.rect.h))) out.push(b);
  }
  return out;
}

/** Top to bottom in rows, left to right in a row. */
export function readingOrder(blanks: Blank[]): Blank[] {
  const foot = (b: Blank) => b.rect.y + Math.min(b.rect.h, 24);
  const rest = [...blanks].sort((a, b) => a.rect.y - b.rect.y), out: Blank[] = [];
  while (rest.length) {
    const first = rest[0]!, row: Blank[] = [], later: Blank[] = [];
    for (const b of rest) {
      const shared = Math.min(foot(first), foot(b)) - Math.max(first.rect.y, b.rect.y);
      const least = Math.min(foot(first) - first.rect.y, foot(b) - b.rect.y);
      (shared > least * 0.5 ? row : later).push(b);
    }
    out.push(...row.sort((a, b) => a.rect.x - b.rect.x));
    rest.splice(0, rest.length, ...later);
  }
  return out;
}

/**
 * Best blank for a finger tap. Tick boxes are small, so they may be missed by
 * a little more and win over a larger area they sit in.
 */
export function blankAt(blanks: Blank[], p: Point, slop = 6): Blank | undefined {
  let best: Blank | undefined, least = Infinity;
  for (const b of blanks) {
    const { x, y, w, h } = b.rect;
    const d = Math.hypot(Math.max(x - p.x, 0, p.x - x - w), Math.max(y - p.y, 0, p.y - y - h));
    const reach = b.kind === 'check' ? Math.max(slop, slop + (14 - Math.min(w, h)) / 2) : slop;
    if (d > reach) continue;
    const score = (b.kind === 'check' ? d - 3 : d) + Math.min(1, w * h / 1e6);
    if (score < least) { least = score; best = b; }
  }
  return best;
}
