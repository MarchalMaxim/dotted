import { apply } from './geometry.ts';
import type { Matrix, Point, Rect, Rot } from './types.ts';

export type FontFamily = 'sans' | 'serif' | 'mono';
export type MarkShape = 'tick' | 'cross' | 'dot';

/**
 * Everything the reader adds is an item. `x,y,w,h` is the item's upright box in
 * view space; `rot` turns it about its centre. Items are immutable: an edit
 * replaces the object, so undo is just keeping old references.
 */
interface ItemBase extends Rect { id: string; rot: Rot }

export interface TextItem extends ItemBase {
  type: 'text';
  text: string;
  size: number;
  color: string;
  font: FontFamily;
  bold?: boolean;
  italic?: boolean;
  /** One character per cell of this width (points). */
  cell?: number;
  /** Wrap at the box width rather than growing sideways. */
  wrap?: boolean;
  /** Horizontal stretch, so replaced text keeps the original's length. */
  stretch?: number;
  /** Printed text this stands in for: removed from the page on export. */
  replaces?: { area: Rect; cover: string; was: string };
}
export interface MarkItem extends ItemBase { type: 'mark'; mark: MarkShape; color: string }
export interface InkItem extends ItemBase {
  type: 'ink';
  /** Strokes as flat [x,y,x,y,…] within a `vw`×`vh` frame that maps onto the box. */
  strokes: number[][];
  vw: number; vh: number;
  /** Stroke width in frame units. */
  width: number;
  color: string;
  highlight?: boolean;
}
export interface ImageItem extends ItemBase {
  type: 'image';
  src: string;
  /** Printed picture this stands in for: removed from the page on export. */
  replaces?: { area: Rect; cover: string };
}
export interface EraseItem extends ItemBase {
  type: 'erase';
  color: string;
  /** Made to take out one printed picture, which is this box exactly. */
  picture?: boolean;
}
export type Item = TextItem | MarkItem | InkItem | ImageItem | EraseItem;

export interface PageState {
  id: string;
  /** Index of the page in the original file. */
  src: number;
  /** Rotation the reader added, clockwise. */
  turn: Rot;
  items: readonly Item[];
}
export type FieldValue = string | boolean | string[];
export interface DocState {
  pages: readonly PageState[];
  /** Values of real form fields, by full field name. Only those that were changed. */
  fields: Readonly<Record<string, FieldValue>>;
}

export const uid = () => Math.random().toString(36).slice(2, 10);

/* ---------- text metrics: identical on screen and in the saved file ---------- */

export const LINE = 1.2;
/** Baseline below the top of a line, in ems, for the bundled metric twins of Helvetica, Times and Courier. */
export const BASE: Record<FontFamily, number> = { sans: 0.9465, serif: 0.9375, mono: 0.8665 };
export const CSS_FONT: Record<FontFamily, string> = { sans: 'Arimo', serif: 'Tinos', mono: 'Cousine' };

/** Break text into the lines it is shown on. `measure` gives a width in ems. */
export function layoutLines(it: TextItem, measure: (s: string) => number): string[] {
  const paras = it.text.split('\n');
  if (!it.wrap) return paras;
  const max = it.w / (it.size * (it.stretch ?? 1)) + 0.001;
  const out: string[] = [];
  for (const para of paras) {
    let line = '';
    for (const word of para.split(/(?<= )/)) {
      if (line && measure((line + word).trimEnd()) > max) { out.push(line); line = ''; }
      let w = word;
      // A single word wider than the box has to break somewhere.
      while (measure(w.trimEnd()) > max && w.length > 1) {
        let n = w.length - 1;
        while (n > 1 && measure(w.slice(0, n)) > max) n--;
        out.push(w.slice(0, n));
        w = w.slice(n);
      }
      line += w;
    }
    out.push(line);
  }
  return out;
}

/* ---------- placement ---------- */

/** Maps an item's own frame (origin top-left, y down, upright) to view space. */
export function itemMatrix(it: Rect & { rot: Rot }): Matrix {
  const cx = it.x + it.w / 2, cy = it.y + it.h / 2;
  const [c, s] = ({ 0: [1, 0], 90: [0, 1], 180: [-1, 0], 270: [0, -1] } as const)[it.rot];
  const a = c, b = s, C = -s, d = c;
  return [a, b, C, d, cx - (a * it.w / 2 + C * it.h / 2), cy - (b * it.w / 2 + d * it.h / 2)];
}

/** The area an item covers in view space. */
export function bounds(it: Rect & { rot: Rot }): Rect {
  if (it.rot % 180 === 0) return { x: it.x, y: it.y, w: it.w, h: it.h };
  return { x: it.x + (it.w - it.h) / 2, y: it.y + (it.h - it.w) / 2, w: it.h, h: it.w };
}

/** Change size while the item's own top-left corner stays put, whatever its rotation. */
export function resizeFrom<T extends Item>(it: T, w: number, h: number): T {
  const before = apply(itemMatrix(it), 0, 0);
  const next = { ...it, w, h };
  const after = apply(itemMatrix(next), 0, 0);
  return { ...next, x: it.x + before.x - after.x, y: it.y + before.y - after.y };
}

/** Follow a page that turns 90° clockwise; `h` is the page height before the turn. */
export function turnItem<T extends Item>(it: T, h: number): T {
  const cx = it.x + it.w / 2, cy = it.y + it.h / 2;
  const nx = h - cy, ny = cx;
  const next = { ...it, x: nx - it.w / 2, y: ny - it.h / 2, rot: ((it.rot + 90) % 360) as Rot };
  if ((next.type === 'text' || next.type === 'image') && next.replaces) {
    const a = next.replaces.area, area = { x: h - a.y - a.h, y: a.x, w: a.h, h: a.w };
    if (next.type === 'text') next.replaces = { ...next.replaces!, area };
    else next.replaces = { ...next.replaces, area };
  }
  return next;
}

/** Turn strokes drawn in view space into an item. */
export function inkFrom(strokes: Point[][], width: number, color: string, highlight = false): InkItem {
  const pts = strokes.flat();
  const pad = width / 2;
  const x = Math.min(...pts.map(p => p.x)) - pad, y = Math.min(...pts.map(p => p.y)) - pad;
  const w = Math.max(...pts.map(p => p.x)) + pad - x, h = Math.max(...pts.map(p => p.y)) + pad - y;
  const r = (v: number) => Math.round(v * 100) / 100;
  return {
    id: uid(), type: 'ink', x, y, w, h, rot: 0, vw: w, vh: h, width, color,
    ...(highlight ? { highlight } : {}),
    strokes: strokes.map(s => s.flatMap(p => [r(p.x - x), r(p.y - y)])),
  };
}

/** A smooth path through the points: quadratic curves between midpoints. */
export type Seg = ['M' | 'L', number, number] | ['Q', number, number, number, number];
export function smooth(s: number[]): Seg[] {
  const out: Seg[] = [['M', s[0], s[1]]];
  if (s.length <= 4) {
    // A dot: a tiny line that round caps turn into a point.
    out.push(['L', s[2] ?? s[0] + 0.01, s[3] ?? s[1]]);
    return out;
  }
  for (let i = 2; i < s.length - 2; i += 2) {
    out.push(['Q', s[i], s[i + 1], (s[i] + s[i + 2]) / 2, (s[i + 1] + s[i + 3]) / 2]);
  }
  out.push(['L', s[s.length - 2], s[s.length - 1]]);
  return out;
}

/** Tick, cross and dot as strokes in a unit square. The dot is a filled circle. */
export const MARK_STROKES: Record<Exclude<MarkShape, 'dot'>, number[][]> = {
  tick: [[0.12, 0.55, 0.4, 0.84, 0.9, 0.14]],
  cross: [[0.16, 0.16, 0.84, 0.84], [0.84, 0.16, 0.16, 0.84]],
};
export const MARK_WIDTH = 0.13;
export const DOT_RADIUS = 0.3;

/* ---------- document and undo ---------- */

export class Doc {
  #undo: DocState[] = [];
  #redo: DocState[] = [];
  #listeners = new Set<(now: DocState, before: DocState) => void>();
  /** Consecutive commits with the same key fold into one undo step. */
  #key = '';

  constructor(public state: DocState) {}

  onChange(fn: (now: DocState, before: DocState) => void) { this.#listeners.add(fn); return () => this.#listeners.delete(fn); }
  get canUndo() { return this.#undo.length > 0; }
  get canRedo() { return this.#redo.length > 0; }

  commit(next: DocState, key = '') {
    if (next === this.state) return;
    if (!key || key !== this.#key) this.#undo.push(this.state);
    if (this.#undo.length > 200) this.#undo.shift();
    this.#key = key;
    this.#redo = [];
    this.#set(next);
  }
  /** End a run of folded commits. */
  seal() { this.#key = ''; }
  /** Take back the current run as if it never happened. */
  drop() { const s = this.#undo.pop(); if (s) { this.#key = ''; this.#set(s); } }
  undo() { const s = this.#undo.pop(); if (s) { this.#redo.push(this.state); this.#key = ''; this.#set(s); } }
  redo() { const s = this.#redo.pop(); if (s) { this.#undo.push(this.state); this.#key = ''; this.#set(s); } }
  #set(next: DocState) {
    const before = this.state;
    this.state = next;
    for (const fn of this.#listeners) fn(next, before);
  }

  page(id: string) { return this.state.pages.find(p => p.id === id); }
  item(pageId: string, id: string) { return this.page(pageId)?.items.find(i => i.id === id); }

  #mapPage(id: string, fn: (p: PageState) => PageState): DocState {
    return { ...this.state, pages: this.state.pages.map(p => (p.id === id ? fn(p) : p)) };
  }
  add(pageId: string, item: Item, key = '') {
    this.commit(this.#mapPage(pageId, p => ({ ...p, items: [...p.items, item] })), key);
  }
  /** Was this item added in the latest undo step? */
  isNew(pageId: string, id: string) {
    const last = this.#undo.at(-1)?.pages.find(p => p.id === pageId);
    return !!last && !last.items.some(i => i.id === id);
  }
  update(pageId: string, item: Item, key = '') {
    if (this.item(pageId, item.id) === item) return;
    this.commit(this.#mapPage(pageId, p => ({ ...p, items: p.items.map(i => (i.id === item.id ? item : i)) })), key);
  }
  remove(pageId: string, id: string) {
    if (!this.item(pageId, id)) return;
    this.commit(this.#mapPage(pageId, p => ({ ...p, items: p.items.filter(i => i.id !== id) })));
  }
  setField(name: string, value: FieldValue, key = '') {
    this.commit({ ...this.state, fields: { ...this.state.fields, [name]: value } }, key);
  }
  /** `h` is the page's current view height. */
  turnPage(pageId: string, h: number) {
    this.commit(this.#mapPage(pageId, p => ({ ...p, turn: ((p.turn + 90) % 360) as Rot, items: p.items.map(i => turnItem(i, h)) })));
  }
  deletePage(pageId: string) {
    if (this.state.pages.length > 1) this.commit({ ...this.state, pages: this.state.pages.filter(p => p.id !== pageId) });
  }
  movePage(pageId: string, to: number) {
    const pages = [...this.state.pages];
    const from = pages.findIndex(p => p.id === pageId);
    if (from < 0 || to < 0 || to >= pages.length || to === from) return;
    pages.splice(to, 0, ...pages.splice(from, 1));
    this.commit({ ...this.state, pages });
  }
}
