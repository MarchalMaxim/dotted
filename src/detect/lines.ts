/** Blanks to write on: rules, underscores and dotted leaders with free paper above. */
import type { Blank, Rect, TextBox } from '../types.ts';
import { clamp, contains } from '../geometry.ts';
import type { Cell } from './cells.ts';
import type { Piece } from './components.ts';
import { posAt, type Rule } from './rules.ts';
import { H_BAR, V_BAR, type Sheet } from './sheet.ts';
import { combOf } from './checks.ts';

/** Rows of dots or dashes. Works on small pieces of print; positions in pixels. */
export function findLeaders(pieces: Piece[], scale: number, fewest = 7, shortest = 18): Rule[] {
  const bits = pieces.filter(p => {
    const w = (p.x1 - p.x0) / scale, h = (p.y1 - p.y0) / scale;
    return h <= 2.6 && w <= 11 && (w <= 2.8 || h <= 1.8);
  }).sort((p, q) => p.x0 - q.x0);
  // Bucket by height on the page to find the next dot quickly.
  const step = 3 * scale, rows = new Map<number, Piece[]>();
  for (const p of bits) {
    const k = Math.floor((p.y0 + p.y1) / 2 / step);
    let r = rows.get(k);
    if (!r) rows.set(k, r = []);
    r.push(p);
  }
  const out: Rule[] = [], used = new Set<Piece>();
  for (const first of bits) {
    if (used.has(first)) continue;
    const chain = [first];
    let pitch = 0;
    for (;;) {
      const last = chain[chain.length - 1]!, ly = (last.y0 + last.y1) / 2, w = last.x1 - last.x0;
      let next: Piece | undefined;
      const k = Math.floor(ly / step);
      for (let j = k - 1; j <= k + 1; j++) {
        const row = rows.get(j);
        if (!row) continue;
        let lo = 0, hi = row.length;
        while (lo < hi) { const m = (lo + hi) >> 1; if (row[m]!.x0 <= last.x0) lo = m + 1; else hi = m; }
        for (; lo < row.length && row[lo]!.x0 - last.x1 < 7 * scale; lo++) {
          const p = row[lo]!;
          if (used.has(p) || Math.abs((p.y0 + p.y1) / 2 - ly) > 0.7 * scale) continue;
          if (Math.abs((p.x1 - p.x0) - w) > Math.max(1.2 * scale, w * 0.4)) continue;
          if (!next || p.x0 < next.x0) next = p;
          break;
        }
      }
      if (!next) break;
      const d = next.x0 - last.x0;
      if (pitch && Math.abs(d - pitch) > Math.max(1 * scale, pitch * 0.22)) break;
      pitch = pitch ? pitch * 0.7 + d * 0.3 : d;
      chain.push(next);
    }
    const last = chain[chain.length - 1]!, dots = first.x1 - first.x0 <= 2.8 * scale;
    if (chain.length < (dots ? fewest : Math.min(4, fewest)) || last.x1 - first.x0 < shortest * scale) continue;
    chain.forEach(p => used.add(p));
    const y0 = (first.y0 + first.y1) / 2, y1 = (last.y0 + last.y1) / 2;
    out.push({
      a: first.x0, b: last.x1, at: (y0 + y1) / 2, slope: (y1 - y0) / (last.x0 - first.x0 || 1),
      thick: first.y1 - first.y0, dark: 100, leader: true,
    });
  }
  return out;
}

interface Stretch {
  /** The rule it lies on. */
  rule: number;
  x0: number; x1: number;
  /** Rule height at the start of the stretch, points. */
  y: number;
  /** Thickness of the rule, points. */
  thick: number;
  /** Free height above. */
  room: number;
  /** The same, leaving out next to nothing of its length. */
  low: number;
  /** Ends of the rule, or of the part of it between two dividers. */
  a: number; b: number;
  /** Where the whole rule starts. */
  from: number;
  /** Closed in by a divider on the left, on the right. */
  walls: [boolean, boolean];
  leader: boolean;
}

export interface LineContext {
  sheet: Sheet;
  rules: Rule[];
  cells: Cell[];
  texts: TextBox[];
  body: number;
}

export function lineBlanks(ctx: LineContext): { lines: Blank[]; charts: Rect[] } {
  const { sheet, rules, cells, body } = ctx, { scale } = sheet.page;
  const cellIds = new Set(cells.map(c => c.region.id));
  const need = clamp(body * 0.75, 6.5, 8.5);
  const stretches: Stretch[] = [];

  rules.forEach((r, ri) => {
    const a = r.a / scale, b = r.b / scale;
    if (b - a < 10) return;
    if (b - a < 60 && !r.leader && partOfLetter(sheet, r)) return;
    const from = Math.max(0, Math.floor(a)), to = Math.min(sheet.w, Math.ceil(b));
    const top = (x: number) => Math.floor((posAt(r, (x + 0.5) * scale) - r.thick / 2) / scale) - 1;
    const isWall = (x: number) => {
      const y = top(x) - 2;
      return y >= 2 && (sheet.bars[y * sheet.w + x]! & V_BAR) > 0 && (sheet.bars[(y - 2) * sheet.w + x]! & V_BAR) > 0;
    };
    // Look at the part between each pair of dividers on its own.
    for (let lo = from; lo < to;) {
      let hi = lo;
      while (hi < to && !isWall(hi)) hi++;
      if (hi - lo >= 10) scanPart(lo, hi, [lo > from || nearWall(lo), hi < to || nearWall(hi)]);
      lo = hi + 1;
    }

    function nearWall(x: number): boolean {
      for (let d = -2; d <= 2; d++) if (x + d >= 0 && x + d < sheet.w && isWall(x + d)) return true;
      return false;
    }

    function scanPart(lo: number, hi: number, walls: [boolean, boolean]): void {
      let start = -1, holes = 0;
      const heights: number[] = [];
      const close = (x1: number) => {
        const x0 = start;
        start = -1;
        if (x0 < 0 || x1 - x0 < 10) return;
        heights.sort((p, q) => p - q);
        stretches.push({
          rule: ri, x0, x1, y: (posAt(r, Math.min((x0 + x1) / 2, x0 + 40) * scale) - r.thick / 2) / scale,
          room: heights[heights.length >> 2]!, low: heights[heights.length >> 4]!, thick: r.thick / scale, a: walls[0] ? lo : a, b: walls[1] ? hi : b, from: a, walls, leader: !!r.leader,
        });
      };
      for (let x = lo; x < hi; x++) {
        const y = top(x);
        let h = 0;
        while (h < 32 && y - h >= 0 && !sheet.print[(y - h) * sheet.w + x] && !(h > 0 && sheet.bars[(y - h) * sheet.w + x])) h++;
        if (h >= need && !finished(x, y)) {
          if (start < 0) { start = x; heights.length = 0; }
          heights.push(h);
          holes = 0;
        } else if (start >= 0 && holes === 0 && h > 1 && x + 1 < hi) {
          holes = 1; // a lone speck is forgiven
        } else {
          close(x - holes);
          holes = 0;
        }
      }
      close(hi);
    }
  });

  /** The bottom edge of a cell has been dealt with; a rule inside a cell has not. */
  function finished(x: number, y: number): boolean {
    const above = sheet.regionAt(x, y - 2);
    return !!above && cellIds.has(above.id) && sheet.regionAt(x, y + 5) !== above;
  }

  const page = contentWidth(sheet);
  const charts = findCharts(rules, sheet);
  const kept = stretches.filter(s => !charts.some(c => contains(c, { x: s.x0, y: s.y - 1 }, 3)) && wanted(s, stretches, ctx, page, cellIds));
  const lines = kept.flatMap(s => byCaption(s, sheet, body)).map(s => {
    let x0 = s.x0, x1 = s.x1;
    // Leave a little air after a label.
    if (sheet.ink(x0 - 2, s.y - body * 0.7, x0, s.y)) x0 += 1.5;
    if (sheet.ink(x1, s.y - body * 0.7, x1 + 2, s.y)) x1 -= 1.5;
    const h = Math.min(s.low >= 7 ? s.low : s.room, body * 1.5);
    return {
      kind: 'line' as const, rect: { x: x0, y: s.y - h, w: x1 - x0, h },
      baseline: s.y - 2, size: clamp(Math.min(body, s.room * 0.85), 7, 14),
    };
  });
  return { lines, charts };
}

/** Strokes of large letters are straight too, but they have the rest of the letter hanging on them. */
function partOfLetter(sheet: Sheet, r: Rule): boolean {
  const { scale } = sheet.page, len = (r.b - r.a) / scale;
  const mid = posAt(r, (r.a + r.b) / 2) / scale, t = r.thick / 2 / scale;
  const below = sheet.ink(r.a / scale, mid + t + 0.5, r.b / scale, mid + t + 1.5);
  const above = sheet.ink(r.a / scale, mid - t - 1.5, r.b / scale, mid - t - 0.5);
  return below > len * 0.12 && above + below > len * 0.15 && len < 40;
}

/** Left and right edge of everything printed. */
function contentWidth(sheet: Sheet): { x0: number; x1: number } {
  let x0 = 0, x1 = sheet.w;
  while (x0 < x1 && sheet.ink(x0, 0, x0 + 1, sheet.h) < 3) x0++;
  while (x1 > x0 && sheet.ink(x1 - 1, 0, x1, sheet.h) < 3) x1--;
  return { x0, x1 };
}

/** Does this stretch of rule ask to be written on, or is it decoration? */
function wanted(s: Stretch, all: Stretch[], ctx: LineContext, page: { x0: number; x1: number }, cellIds: Set<number>): boolean {
  const { sheet, body } = ctx;
  const len = s.b - s.a, width = page.x1 - page.x0, w = s.x1 - s.x0;
  const walled = s.walls[0] || s.walls[1];
  const whole = w > len * 0.92;
  const x = (s.x0 + s.x1) / 2;
  const below = sheet.regionAt(x, s.y + 3.5);
  // Top edge of a box.
  const cap = body * 0.7;
  /** Print standing on the same line, and none of it hanging far below as beside a chart's gridline. */
  const beside = (x0: number, x1: number) => {
    const on = sheet.ink(x0, s.y - cap, x1, s.y + 1), under = sheet.ink(x0, s.y + s.thick + 1, x1, s.y + s.thick + 3.5);
    return on >= 3 && under < on * 0.3;
  };
  // Print on the far side of a divider belongs to another cell.
  const openLeft = !(s.walls[0] && s.x0 < s.a + 3), openRight = !(s.walls[1] && s.x1 > s.b - 3);
  const left = openLeft && beside(s.x0 - 14, s.x0) && standsOn(s, ctx.texts), right = openRight && beside(s.x1, s.x1 + (s.leader ? 24 : 12));

  // Bars and connecting lines of a drawing.
  if (s.thick > 2.4 || (len < 40 && insideGlyph(s, ctx.texts))) return false;
  // Rows of print resting on the rule, or just above it: it separates them.
  const crowd = crowding(s, sheet, Math.min(body * 1.2, 10.5));
  if (s.leader) {
    // ". . . . 17" leads the eye to a number or a box; it is not a blank.
    if (!left) return whole && len > 80 && crowd < 0.25 && (labelInFront(s, ctx, cap) || (len < width * 0.72 && caption(s, sheet)) ||
      all.some(o => o.leader && o.rule !== s.rule && Math.abs(o.a - s.a) < 4 && Math.abs(o.b - s.b) < 12 && Math.abs(o.y - s.y) < 41));
    // Words standing on a dotted rule: a row of a table.
    if (s.x0 > s.a + 6) return false;
    if (right) {
      const tail = sheet.ink(s.b + 45, s.y - cap, s.b + 120, s.y + 1);
      return tail > 0 && all.some(o => o !== s && Math.abs(o.y - s.y) < 3 && o.x0 > s.x1);
    }
    return true;
  }

  const topEdge = below && cellIds.has(below.id) && sheet.regionAt(x, s.y - 3) !== below;
  if (!s.walls[0] && (topEdge || hangsDown(s, sheet))) return false;
  // Edge of a coloured area rather than a rule.
  const over = sheet.tone(s.x0 + 2, s.y - 5, s.x1 - 2, s.y - 2.5), under = sheet.tone(s.x0 + 2, s.y + s.thick + 0.7, s.x1 - 2, s.y + s.thick + 2.7);
  if (!walled && Math.abs(over - under) > 10) return false;

  const slack = sheet.k.clean ? 4 : w > 150 ? 14 : 7;
  const alike = all.filter(o => o.rule !== s.rule && !o.leader && Math.abs(o.a - s.a) < slack && Math.abs(o.b - s.b) < slack &&
    Math.abs(o.y - s.y) > 11 && Math.abs(o.y - s.y) < 46);
  // Rows of a form often share a left edge while their lengths differ ("Address ______", "Town ___").
  const stacked = all.filter(o => o.rule !== s.rule && !o.leader && Math.abs(o.a - s.a) < 3 && Math.abs(o.x0 - s.x0) < 3 &&
    Math.abs(o.y - s.y) > 11 && Math.abs(o.y - s.y) < 100 && o.room >= 10);
  // Gridlines of a chart have their labels level with the line.
  if (openLeft && !left && levelLabel(sheet, s.a - 22, s.a - 2, s.y)) return false;
  if (openRight && !left && !right && levelLabel(sheet, s.b + 2, s.b + 22, s.y)) return false;

  // Figures of a table row, set a little higher than its label.
  const figures = !walled && crowding({ a: s.x0 + 2, b: s.x1 - 2, y: s.y }, sheet, Math.min(body * 1.7, 15)) > 0.12;
  if (whole) {
    if (flanked(s, all, page, sheet) || (!walled && !standsOn(s, ctx.texts))) return false;
    // The rule runs on under a heading in front.
    if (len > width * 0.8 && s.from < s.x0 - 20 && inCapitals(s, ctx.texts)) return false;
    if (left) return s.room >= 8 && !figures && !isAddress(s, ctx.texts) && !endOfSentence(s, ctx.texts);
    if (!walled && crowd > 0.25 && !labelInFront(s, ctx, cap)) return false;
    if (!walled && len > width * 0.6 && crowding(s, sheet, Math.min(body * 1.6, 17)) > 0.1 && !labelInFront(s, ctx, cap)) return false;
    if (s.room >= 10 && !walled && ((stacked.length >= 2 && w > 30 && !right) || labelInFront(s, ctx, cap))) return true;
    // The empty margin beside a table is no field.
    if (s.walls[1] && !s.walls[0] && !alike.length && s.room >= 24) return false;
    if (walled) {
      // One cell of an open table row: closed on both sides, or alike the next row, or labelled.
      const cell = s.walls[0] && s.walls[1] && w < 300 && crowding(s, sheet, body * 1.9) < 0.1;
      return s.room >= 8 && (cell || alike.length > 0 || labelInFront(s, ctx, cap) || openCell(s, sheet) || (len < width * 0.72 && caption(s, sheet)));
    }
    if (alike.length > (len > width * 0.72 ? 1 : 0) && w > 30) return s.room >= 10;
    if (right && len < width * 0.75 && spelled(s, ctx.texts)) return true;
    return len < width * 0.72 && caption(s, sheet);
  }
  // Print stands on part of the rule. "5 ______.00" is fine: the label is in front of the rule, a short unit ends it.
  if (left && s.x0 < s.a + 3 && s.b - s.x1 < Math.max(30, len * 0.4)) return true;
  if (!oneLabel(s, ctx, cap)) return false;
  if (figures) return false;
  // Print on both sides: only if the same rule goes on to end in a blank, as in "Name ____ Date ____".
  // Otherwise this is a row of a table, or underlined text.
  if (s.x1 < s.b - 3 && !all.some(o => o.rule === s.rule && o.x1 > s.b - 3 && o.x0 > s.x1)) return false;
  if (s.x0 > s.a + 3 && (!standsOn(s, ctx.texts) || isAddress(s, ctx.texts) || !asksForIt(s, ctx))) return false;
  // A heading in the middle of its bar.
  const before = s.x0 - s.a, after = s.b - s.x1;
  if (before > 20 && after < 4) {
    const other = all.find(o => o.rule === s.rule && Math.abs(o.x0 - s.a) < 4 && o !== s);
    if (other && Math.abs((other.x1 - other.x0) - w) < 0.25 * w) return false;
  } else if (before < 4 && after > 20) {
    const other = all.find(o => o.rule === s.rule && Math.abs(o.x1 - s.b) < 4 && o !== s);
    if (other && Math.abs((other.x1 - other.x0) - w) < 0.25 * w) return false;
  }
  if (paragraphBelow(s, sheet, body) || (len > width * 0.85 && inCapitals(s, ctx.texts))) return false;
  if (walled) return w > 40;
  if (len > width * 0.7 && !alike.length) return false;
  return w > 24;
}

/**
 * One long rule with several captions under it, "Signature        Date", is
 * several blanks. Each caption starts its own.
 */
function byCaption(s: Stretch, sheet: Sheet, body: number): Stretch[] {
  if (s.leader || s.x1 - s.x0 < 120) return [s];
  const y0 = s.y + 2, y1 = s.y + 2 + body * 1.1, starts: number[] = [];
  let gap = 99, inked = 0;
  for (let x = Math.floor(s.x0); x < s.x1; x++) {
    if (!sheet.ink(x, y0, x + 1, y1)) { gap++; continue; }
    if (gap >= 36) starts.push(x);
    gap = 0;
    inked++;
  }
  // Mostly white below, and no second line of text: captions, not a paragraph.
  if (starts.length < 2 || starts.length > 5 || inked > (s.x1 - s.x0) * 0.5) return [s];
  if (starts[0]! > s.x0 + 40 || sheet.ink(s.x0, y1 + 1, s.x1, y1 + 8) > inked) return [s];
  return starts.map((x, i) => ({
    ...s, x0: i ? x - 2 : s.x0, x1: i + 1 < starts.length ? starts[i + 1]! - 8 : s.x1,
  })).filter(p => p.x1 - p.x0 > 20);
}

/** Dividers go down but not up from both ends: this is the top of a frame. */
function hangsDown(s: Stretch, sheet: Sheet): boolean {
  // Generous sideways, for frames with rounded corners.
  const wall = (x: number, y: number) => sheet.hasBar(Math.round(x), Math.round(y), V_BAR, 5);
  return wall(s.a - 3, s.y + 10) && wall(s.b + 3, s.y + 10) && !(wall(s.a - 3, s.y - 8) && wall(s.b + 3, s.y - 8));
}

/** A short label on the same line, though a good way to the left: labels in a column of their own. */
function labelInFront(s: Stretch, ctx: LineContext, cap: number): boolean {
  const { sheet, texts } = ctx, y0 = s.y - cap;
  let x = s.a - 1;
  while (x > s.a - 180 && x > 0 && !sheet.ink(x - 1, y0, x, s.y + 1)) x--;
  if (x <= 1 || x <= s.a - 180) return false;
  const end = x;
  let gap = 0;
  while (x > 0 && gap < 12) { x--; gap = sheet.ink(x, y0, x + 1, s.y + 1) ? 0 : gap + 1; }
  const start = x + gap;
  if (end - start < (s.walls[0] ? 2 : 6) || end - start > 200) return false;
  // Standing on the line, not on one a little higher or lower.
  const on = sheet.ink(start, y0, end, s.y + 1), under = sheet.ink(start, s.y + 2, end, s.y + 5);
  if (on < (s.walls[0] ? 4 : 6) || under > on * 0.3) return false;
  const label = texts.find(t => t.x < end - 2 && t.x + t.w > end - 4 && t.y < s.y && t.y + t.h > s.y - 5);
  return !label || (label.str.length < 50 && !/[.,;]\s*$/.test(label.str));
}

/** Is the print in front of a stretch, on the same rule, a label rather than the end of a sentence? */
function asksForIt(s: Stretch, ctx: LineContext): boolean {
  const { sheet, texts, body } = ctx;
  const label = texts.filter(t => t.x + t.w <= s.x0 + 6 && t.x + t.w > s.a && t.y < s.y && t.y + t.h > s.y - 4)
    .sort((p, q) => q.x + q.w - p.x - p.w)[0];
  if (label && /[:?$(]\s*$/.test(label.str)) return true;
  if (label && label.str.length > 25 && /[.,;)]\s*$/.test(label.str)) return false;
  // How far back does the print go without a wide gap?
  let x = s.x0, gap = 0;
  while (x > s.a && gap < body * 1.6) { x--; gap = sheet.ink(x, s.y - body * 0.8, x + 1, s.y) ? 0 : gap + 1; }
  return s.x0 - x - gap < Math.min((s.b - s.a) * 0.4, 230);
}

/** A cell without a wall on its outer side, "Name shown on return" printed small at its top left. */
function openCell(s: Stretch, sheet: Sheet): boolean {
  let y = Math.floor(s.y - 12);
  const x = Math.round(s.a + Math.min(60, (s.b - s.a) / 2));
  while (y > s.y - 32 && !sheet.hasBar(x, y, H_BAR, 0)) y--;
  if (y <= s.y - 32) return false;
  const label = sheet.ink(s.a, y + 1, s.b, s.y - s.low), start = sheet.ink(s.a, y + 1, s.a + 24, s.y - s.low);
  return label > 12 && start > 4 && sheet.ink(s.a, s.y - Math.max(7, s.low), s.b, s.y) < 4;
}

/** A web address in front of a rule is a letterhead. */
function isAddress(s: Stretch, texts: TextBox[]): boolean {
  return texts.some(t => Math.abs(t.x + t.w - s.x0) < 16 && t.y < s.y && t.y + t.h > s.y - 5 && /www\.|https?:|\w@\w/i.test(t.str));
}

/** With a text layer, tell a label standing on the rule from a tail of a "y" that hangs down to it. */
function standsOn(s: Stretch, texts: TextBox[]): boolean {
  const before = texts.filter(t => t.x < s.x0 && t.x + t.w > s.x0 - 14 && t.y < s.y && t.y + t.h * 0.8 > s.y - 16);
  return !before.length || before.some(t => t.y + t.h * 0.8 > s.y - 7.5);
}

/** Running text that happens to be followed by a rule. */
function endOfSentence(s: Stretch, texts: TextBox[]): boolean {
  return texts.some(t => Math.abs(t.x + t.w - s.x0) < 16 && t.y < s.y && t.y + t.h > s.y - 5 && t.str.length > 60 && /[\p{L}.,;]\s*$/u.test(t.str));
}

/** "EDUCATION" on a rule across the page heads a section. */
function inCapitals(s: Stretch, texts: TextBox[]): boolean {
  return texts.some(t => t.x + t.w > s.a - 4 && t.x + t.w < s.x0 + 6 && t.y < s.y && t.y + t.h > s.y - 5 && /^[^\p{Ll}:]{4,}$/u.test(t.str.trim()));
}

/** Two equal rules with words centred between them: a letterhead or a heading. */
function flanked(s: Stretch, all: Stretch[], page: { x0: number; x1: number }, sheet: Sheet): boolean {
  const w = s.b - s.a;
  // "First name ____ Last name ____" looks alike but for the label in front.
  const labelled = (a: number) => sheet.ink(a - 90, s.y - 8, a - 2, s.y) > 3;
  // Nor is a pair with its captions below, "Signature" and "Date", a heading.
  if (sheet.ink(s.a, s.y + 3, s.b, s.y + 13) > 6) return false;
  return w > 60 && all.some(o => o !== s && Math.abs(o.y - s.y) < 2 && Math.abs(o.b - o.a - w) < w * 0.12 &&
    [(page.x0 + page.x1) / 2, sheet.w / 2].some(mid => Math.abs((Math.min(o.a, s.a) + Math.max(o.b, s.b)) / 2 - mid) < 14) && Math.max(o.a, s.a) - Math.min(o.b, s.b) > 40 &&
    sheet.ink(Math.min(o.b, s.b) + 2, s.y - 8, Math.max(o.a, s.a) - 2, s.y + 4) > 12 && !labelled(Math.min(o.a, s.a)));
}

/** Share of the rule with print closer above it than a line of writing needs. */
function crowding(s: { a: number; b: number; y: number }, sheet: Sheet, reach: number): number {
  let n = 0;
  const from = Math.floor(s.a), to = Math.ceil(s.b);
  for (let x = from; x < to; x++) if (sheet.ink(x, s.y - reach, x + 1, s.y - 0.5)) n++;
  return n / (to - from);
}

/** The bar of a sign such as "±" or of a letter, going by the text layer. */
function insideGlyph(s: Stretch, texts: TextBox[]): boolean {
  const x = (s.a + s.b) / 2;
  return texts.some(t => {
    if (x < t.x || x > t.x + t.w || s.y < t.y + t.h * 0.1 || s.y > t.y + t.h) return false;
    const at = Math.floor((x - t.x) / t.w * t.str.length);
    return /[^\s_.…–—-]/.test(t.str[at] ?? ' ') && s.b - s.a < t.size * 1.3;
  });
}

/** Words behind the rule, "____ (initials)", and not just a stop or a colon. */
function spelled(s: Stretch, texts: TextBox[]): boolean {
  return !texts.length || texts.some(t => t.x + t.w > s.b + 6 && t.x < s.b + 14 && t.y < s.y && t.y + t.h > s.y - 5 && /\p{L}{2}/u.test(t.str));
}

/**
 * Print stands on the rule. That is fine for "Name ______" and for
 * "Name: _____ Date: _____", while more pieces of print make it a table row.
 */
function oneLabel(s: Stretch, { sheet, texts, body }: LineContext, cap: number): boolean {
  const pieces: [number, number][] = [];
  for (let x = Math.floor(s.a); x < s.b; x++) {
    if (!sheet.ink(x, s.y - cap, x + 1, s.y - 0.5)) continue;
    const last = pieces[pieces.length - 1];
    if (last && x - last[1] < body * 1.2) last[1] = x + 1; else pieces.push([x, x + 1]);
  }
  if (pieces.length <= 1) return pieces.length === 1 || crowding(s, sheet, body * 1.5) < 0.2;
  const asks = pieces.filter(([a, b]) => texts.some(t => t.x < b && t.x + t.w > a && t.x + t.w < b + 6 && t.y < s.y && t.y + t.h > s.y - 5 && /[:?]\s*$/.test(t.str)));
  return pieces.length <= 4 && (texts.length ? asks.length === pieces.length : pieces.length === 2 && pieces[0]![0] < s.a + 6 && pieces[1]![1] < s.b - 40);
}

/** A rule between a heading and the text that follows. */
function paragraphBelow(s: Stretch, sheet: Sheet, body: number): boolean {
  let inked = 0, last = s.a;
  for (let x = Math.floor(s.a); x < s.b; x++) if (sheet.ink(x, s.y + 2, x + 1, s.y + body * 1.9)) { inked++; last = x; }
  return inked > (s.b - s.a) * 0.6 && last > s.a + (s.b - s.a) * 0.75;
}

/** A label level with the end of a rule, not standing on it: the scale of a chart. */
function levelLabel(sheet: Sheet, x0: number, x1: number, y: number): boolean {
  const up = sheet.ink(x0, y - 6, x1, y), down = sheet.ink(x0, y, x1, y + 6);
  return up >= 4 && down >= up * 0.5 && down <= up * 2 && sheet.ink(x0, y - 1, x1, y + 1) >= 2 &&
    !sheet.ink(x0, y - 9, x1, y - 7) && !sheet.ink(x0, y + 7, x1, y + 9);
}

/** Areas with three or more gridlines, each labelled at one end. */
export function findCharts(rules: Rule[], sheet: Sheet): Rect[] {
  const { scale } = sheet.page, out: Rect[] = [];
  const grid = rules.filter(r => !r.leader && r.b - r.a > 14 * scale).map(r => ({ a: r.a / scale, b: r.b / scale, y: r.at / scale }))
    .filter(r => levelLabel(sheet, r.a - 22, r.a - 2, r.y) || levelLabel(sheet, r.b + 2, r.b + 22, r.y));
  // The columns of the chart may cut its gridlines short, on either side.
  for (const side of ['a', 'b'] as const) {
    const left = [...grid];
    while (left.length) {
      const s = left.pop()!, same = [s];
      for (let i = left.length - 1; i >= 0; i--) if (Math.abs(left[i]![side] - s[side]) < 3) same.push(...left.splice(i, 1));
      if (same.length < 3) continue;
      const ys = same.map(o => o.y).sort((p, q) => p - q), gap = ys[1]! - ys[0]!, y = ys[0]! - 40;
      if (gap < 14 || ys.some((v, i) => i > 1 && Math.abs(v - ys[i - 1]! - gap) > 2 && Math.abs(v - ys[i - 1]! - gap * 2) > 3)) continue;
      const x0 = Math.min(...same.map(o => o.a)), x1 = Math.max(...same.map(o => o.b));
      out.push({ x: x0 - 2, y, w: x1 - x0 + 4, h: ys[ys.length - 1]! + gap * 1.2 - y });
    }
  }
  return out;
}

/** Small print under the rule that names it, such as "(signature)". */
function caption(s: Stretch, sheet: Sheet): boolean {
  const len = s.b - s.a;
  const ink = sheet.ink(s.a, s.y + 1.5, s.b, s.y + 14);
  if (ink < 6) return false;
  // Running text goes on past the end of the rule.
  if (sheet.ink(s.b + 2, s.y + 1.5, s.b + 14, s.y + 13) > 4 && sheet.ink(s.b - 12, s.y + 1.5, s.b, s.y + 13) > 4) return false;
  return sheet.ink(s.a - 10, s.y + 1.5, s.a - 1, s.y + 13) < 4 && len > 16;
}

/**
 * Combs drawn as a line with short marks standing on it, one gap per character.
 * The marks are too short to be dividers, so look for them in the pixels.
 */
export function tickedLines(sheet: Sheet, rules: Rule[], body: number): Blank[] {
  const { width: W, scale } = sheet.page, { c, ink, faint } = sheet.k, out: Blank[] = [];
  for (const r of rules) {
    if (r.b - r.a < 24 * scale) continue;
    const marks: { x: number; w: number }[] = [];
    // Marks reach from the rule to about 4pt above it.
    const lo = Math.round(r.thick / 2 + 1), hi = Math.round(r.thick / 2 + 4 * scale);
    const strong = Math.min(ink, Math.max(faint, r.dark * 0.4));
    let run = 0;
    for (let x = Math.max(0, Math.round(r.a - scale)); x <= Math.min(W - 1, r.b + scale); x++) {
      const y = Math.round(posAt(r, x));
      let n = 0;
      for (let d = lo; d < hi; d++) if (y - d >= 0 && c[(y - d) * W + x]! > strong) n++;
      // Dashed marks have holes.
      if (n >= (hi - lo) * 0.5) { run++; continue; }
      if (run) marks.push({ x: (x - run / 2) / scale, w: run / scale });
      run = 0;
    }
    if (run) marks.push({ x: (r.b + scale - run / 2) / scale, w: run / scale });

    for (let i = 0; i < marks.length;) {
      let j = i + 1;
      const pitch = j < marks.length ? marks[j]!.x - marks[i]!.x : 0;
      while (j + 1 < marks.length && Math.abs(marks[j + 1]!.x - marks[j]!.x - pitch) < Math.max(1.3, pitch * 0.1)) j++;
      const run = marks.slice(i, j + 1), cells = run.map(m => m.x);
      i = Math.max(i + 1, j);
      if (pitch < 7 || pitch > 30 || run.some(m => m.w > 2.2)) continue;
      // The first and last cell may lack an outer mark.
      if (Math.abs(cells[0]! - r.a / scale - pitch) < 2) cells.unshift(r.a / scale);
      if (Math.abs(r.b / scale - cells[cells.length - 1]! - pitch) < 2) cells.push(r.b / scale);
      if (cells.length < 4) continue;
      const foot = (posAt(r, (cells[0]! + pitch) * scale) - r.thick / 2) / scale;
      const h = Math.min(18, Math.max(11, body * 1.3));
      // Letters standing on the rule can look regular, but they are not this empty.
      if (sheet.ink(cells[0]! + 1, foot - h, cells[cells.length - 1]! - 1, foot - 5) > cells.length * h * 0.6) continue;
      const comb = combOf(cells.slice(1).map((x, k) => ({ x: cells[k]!, y: foot - h, w: x - cells[k]!, h })));
      out.push({ ...comb, baseline: foot - 2.5 });
    }
  }
  return out;
}
