/** Boxes and table cells: decide which are waiting for an answer, and where in them to write. */
import type { Blank, Rect, TextBox } from '../types.ts';
import { clamp, overlap } from '../geometry.ts';
import { combOf, insideWord } from './checks.ts';
import type { Paper } from './image.ts';
import { posAt, type Rule } from './rules.ts';
import type { Region, Sheet } from './sheet.ts';

export interface Cell {
  region: Region;
  /** Inside of the cell, clear of its rules. */
  x0: number; y0: number; x1: number; y1: number;
  /** Printed squares inside. */
  ink: number;
  /** Shaded noticeably darker than the paper. */
  shaded: boolean;
  /** Told apart by its tone, with no line drawn around it. */
  bare: boolean;
  /** Darker than the paper, if only slightly. */
  tinted: boolean;
  /** Holds tick boxes, so its print is their captions. */
  ticks: boolean;
  /** How much of the print is above, below and to the left of `free`. */
  above: number; under: number; before: number;
  /** Best place to write, if there is room. */
  free?: Rect;
  text: string;
}

/** Closed rectangular regions. `skew` is the lean of the page. */
export function findCells(sheet: Sheet, skew: number, paper: Paper, texts: TextBox[], checks: Blank[], drawn: Rule[]): Cell[] {
  const cells: Cell[] = [], s = Math.abs(skew), { scale } = sheet.page;
  for (const r of sheet.regions) {
    const bw = r.x1 - r.x0, bh = r.y1 - r.y0;
    if (bw < 5 || bh < 5 || r.area < 40) continue;
    if (r.x0 <= 1 || r.y0 <= 1 || r.x1 >= sheet.w - 1 || r.y1 >= sheet.h - 1) continue;
    // Undo the lean before asking how much of its bounding box the region fills.
    const w = (bw - s * bh) / (1 - s * s), h = (bh - s * bw) / (1 - s * s);
    if (w < 4 || h < 4) continue;
    const fill = r.area / (w * h);
    if (fill < 0.86 || fill > 1.2) continue;
    if (bw > sheet.w * 0.8 && bh > sheet.h * 0.5) continue;

    const mx = (r.x0 + r.x1) >> 1, my = (r.y0 + r.y1) >> 1;
    if (sheet.regionAt(mx, my) !== r) continue;
    // On a slanted page the start of the line matters most, as writing begins there.
    const px = Math.min(mx, r.x0 + 40);
    const reach = (x: number, y: number, dx: number, dy: number) => {
      while (sheet.regionAt(x + dx, y + dy) === r) { x += dx; y += dy; }
      return dx ? x : y;
    };
    const probe = sheet.regionAt(px, my) === r ? px : mx;
    const c: Cell = {
      region: r,
      x0: reach(probe, my, -1, 0), x1: reach(probe, my, 1, 0) + 1,
      y0: reach(probe, my, 0, -1), y1: reach(probe, my, 0, 1) + 1,
      ink: 0, shaded: false, bare: false, tinted: false, ticks: false, above: 0, under: 0, before: 0, text: '',
    };
    const inset = Math.min(1.5, (c.y1 - c.y0) * 0.1);
    c.ink = sheet.ink(c.x0 + inset, c.y0 + inset, c.x1 - inset, c.y1 - inset);
    // A few stray specks are dirt, not a label.
    if (c.ink <= 1 + (c.x1 - c.x0) * (c.y1 - c.y0) / 2500) c.ink = 0;
    c.free = c.ink ? freeRect(sheet, c) : { x: c.x0, y: c.y0, w: c.x1 - c.x0, h: c.y1 - c.y0 };
    const f = c.free ?? { x: c.x0, y: c.y0, w: c.x1 - c.x0, h: c.y1 - c.y0 };
    c.above = sheet.ink(c.x0 + 1, c.y0 + 1, c.x1 - 1, f.y);
    c.under = sheet.ink(c.x0 + 1, f.y + f.h, c.x1 - 1, c.y1 - 1);
    c.before = sheet.ink(c.x0 + 1, c.y0 + 1, f.x, c.y1 - 1);
    const tone = sheet.tone(f.x + 1, f.y + 1, f.x + f.w - 1, f.y + f.h - 1);
    const near = paper.at((f.x + f.w / 2) * scale, (f.y + f.h / 2) * scale);
    // On an evenly lit page a large grey panel must not pass for paper.
    const white = sheet.k.ink <= 30 ? Math.max(near, sheet.k.paper) : near;
    c.shaded = tone < white - 42 || tone < 120;
    c.tinted = tone < white - (sheet.k.clean ? 6 : 14);
    /** Is there a rule along this edge? */
    const ruled = (y: number) => drawn.some(d => {
      const from = Math.max(d.a / scale, c.x0), to = Math.min(d.b / scale, c.x1);
      return to - from > (c.x1 - c.x0) * 0.6 && Math.abs(posAt(d, (from + to) / 2 * scale) / scale - y) < 2.5;
    });
    const top = ruled(c.y0 - 0.5), foot = ruled(c.y1 + 0.5);
    c.bare = !top && !foot || !(top && foot) && tone < white - (sheet.k.clean ? 4 : 9);
    // Without a border, its tone must end where it ends; or else it is only part of a panel.
    if (c.bare && !c.ink) {
      const over = sheet.tone(c.x0 + 2, c.y0 - 5, c.x1 - 2, c.y0 - 2.5), under = sheet.tone(c.x0 + 2, c.y1 + 2.5, c.x1 - 2, c.y1 + 5);
      if (Math.abs(over - tone) < 4 || Math.abs(under - tone) < 4) c.shaded = true;
    }
    c.ticks = checks.some(k => {
      const x = k.rect.x + k.rect.w / 2, y = k.rect.y + k.rect.h / 2;
      return x > c.x0 && x < c.x1 && y > c.y0 && y < c.y1 && k.rect.w < (c.x1 - c.x0) * 0.8;
    });
    if (texts.length && c.ink) {
      c.text = texts.filter(t => overlap(t, { x: c.x0, y: c.y0, w: c.x1 - c.x0, h: c.y1 - c.y0 }) > t.w * t.h * 0.5)
        .map(t => t.str).join(' ').trim();
    }
    cells.push(c);
  }
  return cells;
}

/** Largest useful rectangle without print inside a cell. */
function freeRect(sheet: Sheet, c: Cell): Rect | undefined {
  const { print, label, w: W } = sheet, own = c.region.id + 1;
  const x0 = c.x0 + 1, x1 = c.x1 - 1, y0 = c.y0 + 1, y1 = c.y1 - 1, w = x1 - x0;
  if (w < 8 || y1 - y0 < 6) return;
  const up = new Int32Array(w + 1), stack = new Int32Array(w + 1);
  let best: Rect | undefined, top = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * W + x0 + x;
      up[x] = print[i] || label[i] !== own ? 0 : up[x]! + 1;
    }
    // Classic largest-rectangle-under-a-histogram sweep.
    let n = 0;
    for (let x = 0; x <= w; x++) {
      const h = x < w ? up[x]! : 0;
      while (n && up[stack[n - 1]!]! >= h) {
        const rh = up[stack[--n]!]!, left = n ? stack[n - 1]! + 1 : 0, rw = x - left;
        if (rh < 7 || rw < 12) continue;
        // One comfortable line of writing counts most; beyond that, more room is a small bonus.
        const score = Math.min(rw, 260) * Math.min(rh, 12) * (rh < 9 ? 0.7 : 1) + rw * rh * 0.05;
        if (score > top) { top = score; best = { x: x0 + left, y: y - rh + 1, w: rw, h: rh }; }
      }
      stack[n++] = x;
    }
  }
  return best;
}

/** Turn cells into blanks. `body` is the usual text size, `texts` whether there is a text layer. */
export function cellBlanks(sheet: Sheet, cells: Cell[], body: number, texts: TextBox[]): Blank[] {
  const out: Blank[] = [], used = new Set<Cell>();
  const byRegion = new Map(cells.map(c => [c.region.id, c]));
  const combs = findCombs(cells, byRegion, sheet);
  for (const row of combs) {
    row.forEach(c => used.add(c));
    out.push(combOf(row.map(c => ({ x: c.x0, y: c.y0, w: c.x1 - c.x0, h: c.y1 - c.y0 }))));
  }

  const groups = cluster(sheet, cells, byRegion);
  for (const group of groups) {
    const verdicts = judge(group, body, texts.length > 0);
    for (const c of group) {
      if (used.has(c) || !verdicts.has(c)) continue;
      const f = c.free!;
      if (!c.ink && f.w <= 24 && f.h <= 24 && f.w >= 5 && f.h >= 5 && f.w / f.h > 0.72 && f.w / f.h < 1.4) {
        // Large letters can enclose white too: the "c" and "e" of "once".
        if (insideWord(texts, f.x + f.w / 2, f.y + f.h / 2)) continue;
        out.push({ kind: 'check', rect: f, size: clamp(f.h, 7, 14) });
        continue;
      }
      if (f.w < 14 || f.h < 7) continue;
      out.push(boxBlank(f, body));
    }
  }
  return out;
}

export function boxBlank(f: Rect, body: number): Blank {
  const pad = f.w > 30 ? 2 : 1;
  const rect = { x: f.x + pad, y: f.y, w: f.w - pad * 2, h: f.h };
  const size = clamp(Math.min(body, f.h * 0.72), 7, 14);
  const multiline = f.h >= 2.7 * size && f.w > 60;
  return {
    kind: 'box', rect, size,
    baseline: multiline ? f.y + size * 1.15 : f.y + f.h / 2 + size * 0.35,
    ...(multiline ? { multiline } : {}),
  };
}

/** Cells that share a border belong to the same table. */
function cluster(sheet: Sheet, cells: Cell[], byRegion: Map<number, Cell>): Cell[][] {
  const parent = new Map<Cell, Cell>(cells.map(c => [c, c]));
  const find = (c: Cell): Cell => {
    while (parent.get(c) !== c) c = parent.get(c)!;
    return c;
  };
  for (const c of cells) {
    const my = (c.y0 + c.y1) / 2, mx = (c.x0 + c.x1) / 2;
    for (const [x, y] of [[c.x1 + 1, my], [c.x1 + 2.5, my], [c.x1 + 4, my], [mx, c.y1 + 1], [mx, c.y1 + 2.5], [mx, c.y1 + 4], [c.x0 + 4, c.y1 + 2.5]] as const) {
      const r = sheet.regionAt(x, y), o = r && byRegion.get(r.id);
      if (o && o !== c) parent.set(find(c), find(o));
    }
  }
  const groups = new Map<Cell, Cell[]>();
  for (const c of cells) {
    const root = find(c);
    let g = groups.get(root);
    if (!g) groups.set(root, g = []);
    g.push(c);
  }
  return [...groups.values()];
}

/** Which cells of a table are waiting to be filled in? */
function judge(group: Cell[], body: number, texts: boolean): Set<Cell> {
  const yes = new Set<Cell>();
  const rows = new Map<Cell, Cell[]>(), headers = new Set<Cell>();
  for (const c of group) {
    rows.set(c, group.filter(o => Math.abs(o.y0 - c.y0) < 2.5 && Math.abs(o.y1 - c.y1) < 2.5));
    // A label with an empty cell of the same width right below it: the answer goes there.
    if (c.ink && group.some(o => !o.ink && Math.abs(o.x0 - c.x0) < 3 && Math.abs(o.x1 - c.x1) < 3 && o.y0 >= c.y1 - 1 && o.y0 < c.y1 + 5)) headers.add(c);
  }
  /** Room below, above or beside the print for an answer. */
  const roomy = (c: Cell) => {
    const f = c.free;
    if (!f || c.shaded || c.ticks) return false;
    // A tinted bar with a heading in it. An empty one may be a field.
    if (c.ink && (c.bare || c.tinted && c.text && !/[:?]\s*$/.test(c.text) && c.y1 - c.y0 < body * 2.2)) return false;
    if (!c.ink) return true;
    const w = c.x1 - c.x0, h = c.y1 - c.y0;
    if (f.w >= w * 0.6 && f.h >= Math.max(8, Math.min(body * 0.9, 10))) return true;
    return f.h >= Math.min(8, h * 0.6) && f.w >= Math.max(40, w * 0.4);
  };
  // The grid of a chart: many cells and not a word in any of them.
  if (texts && new Set(group.map(c => Math.round(c.x0 / 4))).size >= 5 && group.length >= 20 && group.filter(c => c.ink).length < group.length * 0.1 && !group.some(c => /\p{L}{2}/u.test(c.text))) return yes;
  const inked = group.filter(c => c.ink), stacked = group.filter(c => {
    const f = c.free;
    return c.ink && f && roomy(c) && f.w >= (c.x1 - c.x0) * 0.6 && (f.h < c.y1 - c.y0 - 5 || rows.get(c)!.length < 3);
  });
  /** "+", "$" or "(   )" in front of the space for an amount or a phone number. */
  const sign = (c: Cell) => texts ? !/[a-z0-9]/i.test(c.text) : c.before >= 2 && c.before < 16 && c.before > c.ink * 0.7;
  // A table where nearly everything is printed is there to be read.
  const data = inked.filter(c => !sign(c)).length;
  const reading = group.length >= 6 && data >= group.length * 0.8 && stacked.length < inked.length * 0.4;
  for (const c of group) {
    if (!roomy(c)) continue;
    const row = rows.get(c)!;
    if (!c.ink) {
      if (group.length < 3 || meantToBeFilled(c, row, group)) yes.add(c);
      continue;
    }
    if (headers.has(c) || c.x1 - c.x0 < 32) continue;
    if (reading && !sign(c) && !/[:?]\s*$/.test(c.text)) continue;
    // An amount, a date: already filled in.
    if (/^[\d$€£¥.,%()/:\-\s]+$/.test(c.text) && /\d.*\d.*\d/.test(c.text)) continue;
    if (/\b(office|official|staff|agency) use\b|do not (use|write)/i.test(c.text)) continue;
    const f = c.free!, w = c.x1 - c.x0;
    // The gap between two paragraphs is not a field.
    if (f.h < body * 2.5 && f.y - c.y0 > 4 && c.y1 - f.y - f.h > 4 && c.above > 12 && c.under > 12) continue;
    if (/[.)]$/.test(c.text) && c.text.length > 30 && f.w < w * 0.6) continue;
    if (f.w >= w * 0.6 && f.y > c.y0 + 4) {
      // Under a label. If most of the row is full of text, the room is just what a taller neighbour left over.
      const full = row.filter(o => o !== c && o.ink && !roomy(o)).length;
      if (row.length > 1 && full * 2 > row.length - 1) continue;
      yes.add(c);
      continue;
    }
    // Beside a label on the same line. If the next cell is empty, that is where the answer goes.
    const next = row.filter(o => o.x0 >= c.x1 - 1).sort((p, q) => p.x0 - q.x0)[0];
    if (next && !next.ink) continue;
    if (c.under > 6 && c.above < 3 && group.length > 3) continue;
    // Print at the far end of the cell is a figure, unless it is a unit: "____ %".
    if (c.before < 3 && (texts ? !/^\W*(00|%|\p{L}{1,3})\W*$/u.test(c.text) : c.ink > 25 || row.length > 2)) continue;
    const colon = /[:?$]\s*$/.test(c.text);
    if (!colon && !sign(c) && texts && row.length > 1) continue;
    if (!colon && !sign(c) && f.w < w * 0.5) continue;
    if (f.x < c.x0 + w * 0.25 && f.w < w * 0.6) continue;
    yes.add(c);
  }
  return yes;
}

/**
 * An empty cell among cells with data is just that. One to fill in belongs to a
 * column or a row that is empty but for its heading.
 */
function meantToBeFilled(c: Cell, row: Cell[], group: Cell[]): boolean {
  const column = group.filter(o => Math.abs(o.x0 - c.x0) < 3 && Math.abs(o.x1 - c.x1) < 3).sort((p, q) => p.y0 - q.y0);
  while (column.length && column[0]!.ink) column.shift();
  const gaps = column.filter(o => !o.ink).length;
  if (gaps >= 2 && gaps >= column.length * 0.7) return true;
  if (column.length === 1 && row.length > 1 && row.every(o => !o.ink)) return true;
  // Rightwards from the label in front, up to the next one.
  const before = row.filter(o => o.ink && o.x1 <= c.x0 + 2);
  const others = row.filter(o => o !== before[0]);
  return before.length > 0 && others.filter(o => !o.ink).length >= others.length * 0.5;
}

/** Runs of three or more equal narrow empty cells. */
function findCombs(cells: Cell[], byRegion: Map<number, Cell>, sheet: Sheet): Cell[][] {
  const narrow = (c: Cell) => {
    const w = c.x1 - c.x0, h = c.y1 - c.y0;
    return !c.ink && !c.shaded && w >= 6 && w <= 27 && h >= 7 && h <= 34 && w < h * 1.9;
  };
  const runs: Cell[][] = [], seen = new Set<Cell>();
  for (const c of [...cells].sort((a, b) => a.x0 - b.x0)) {
    if (seen.has(c) || !narrow(c)) continue;
    const run = [c];
    for (let last = c; ;) {
      let next: Cell | undefined;
      // Neighbours share a border, or stand a small gap apart.
      for (const d of [2.5, 4, 5.5]) {
        const r = sheet.regionAt(last.x1 + d, (last.y0 + last.y1) / 2);
        next = r && byRegion.get(r.id);
        if (next && next !== last) break;
      }
      if (!next || next === last || seen.has(next) || !narrow(next)) break;
      if (Math.abs((next.x1 - next.x0) - (c.x1 - c.x0)) > 1.6 + (c.x1 - c.x0) * 0.08) break;
      if (Math.abs(next.y0 - last.y0) > 1.6 || Math.abs(next.y1 - last.y1) > 1.6) break;
      run.push(last = next);
    }
    if (run.length < 3) continue;
    run.forEach(r => seen.add(r));
    runs.push(run);
  }
  // Many such rows directly on top of each other are a grid to tick, not letters to spell.
  return runs.filter(run => {
    const same = runs.filter(o => Math.abs(o[0]!.x0 - run[0]!.x0) < 2 && o.length === run.length &&
      Math.abs(o[0]!.y0 - run[0]!.y0) < (run[0]!.y1 - run[0]!.y0 + 2) * 3.5);
    return same.length < 5;
  });
}
