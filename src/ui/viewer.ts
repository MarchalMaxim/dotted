import type { Source } from '../pdf/source.ts';
import type { PageState } from '../model.ts';
import { clamp } from '../geometry.ts';
import type { Point, Rect, Rot } from '../types.ts';
import { h } from './dom.ts';

/**
 * Layer units per point. Overlays are laid out at four times their nominal size
 * and scaled down: text stays precise, and iOS doesn't zoom in on "small" inputs.
 */
export const U = 4;
const GAP = 14, SIDE = 12;
/** Largest canvas, in pixels. Beyond it, only the visible part is drawn sharply. */
const MAX_PIXELS = 5_000_000;

export interface PageView {
  id: string; src: number; turn: Rot; index: number;
  /** Size in points. */
  w: number; h: number;
  el: HTMLElement; layer: HTMLElement;
  /** Highlighter marks. A layer of its own, because blending only reaches what is outside a transformed element. */
  tint: HTMLElement;
  base: HTMLCanvasElement | null;
  /** Pixels per point of `base`. */
  scale: number;
  detail: HTMLCanvasElement | null;
  detailKey: string;
}
interface Slot { page: PageState; w: number; h: number; top: number }
export interface Hit { view: PageView; point: Point }

export class Viewer {
  zoom = 1;
  readonly mounted = new Map<string, PageView>();
  #slots: Slot[] = [];
  #scroller: HTMLElement;
  #content = h('div', { class: 'pages' });
  #width = 0; #height = 0; #contentW = 0;
  #extra = 0;
  #timer = 0; #frame = 0;
  #job: { id: string; cancel(): void } | null = null;
  #fitted = true;
  #dead = false;
  #ro: ResizeObserver;

  onmount: (v: PageView) => void = () => {};
  onunmount: (v: PageView) => void = () => {};
  onview: () => void = () => {};
  ondrawn: (v: PageView) => void = () => {};
  /** A second finger landed: drop any stroke in progress. */
  onpinch: () => void = () => {};
  /** The visible area changed, for instance because the keyboard opened. */
  onresize: () => void = () => {};

  constructor(host: HTMLElement, private source: Source) {
    this.#scroller = host;
    host.replaceChildren(this.#content);
    host.addEventListener('scroll', () => this.#queue(), { passive: true });
    host.addEventListener('wheel', e => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      this.zoomTo(this.zoom * Math.exp(-clamp(e.deltaY, -60, 60) / 150), e.clientX, e.clientY);
    }, { passive: false });
    this.#pinch(host);
    this.#ro = new ResizeObserver(() => this.#resized());
    this.#ro.observe(host);
    this.#measure();
  }

  destroy() {
    this.#dead = true;
    this.#ro.disconnect();
    this.#job?.cancel();
    clearTimeout(this.#timer);
    cancelAnimationFrame(this.#frame);
    for (const v of [...this.mounted.values()]) this.#unmount(v);
  }

  /* ---------- layout ---------- */

  #measure() { this.#width = this.#scroller.clientWidth; this.#height = this.#scroller.clientHeight; }
  #resized() {
    const w = this.#width;
    this.#measure();
    if (this.#width !== w && this.#fitted) this.#keep(() => { this.zoom = this.fitZoom(); });
    else this.#layout();
    this.onresize();
  }

  /** Zoom at which the widest page fills the screen. */
  fitZoom() {
    const w = Math.max(1, ...this.#slots.map(p => p.w));
    return Math.min((this.#width - SIDE * 2) / w, 1.6);
  }
  get isFit() { return this.#fitted; }

  setPages(pages: readonly PageState[]) {
    const first = !this.#slots.length;
    const apply = () => {
      this.#slots = pages.map(page => ({ page, ...this.source.size(page.src, page.turn), top: 0 }));
      for (const v of [...this.mounted.values()]) {
        const i = this.#slots.findIndex(sl => sl.page.id === v.id);
        const sl = this.#slots[i];
        if (!sl || sl.page.turn !== v.turn || sl.w !== v.w || sl.h !== v.h) this.#unmount(v);
        else v.index = i;
      }
      if (first || this.#fitted) this.zoom = this.fitZoom();
    };
    if (first) { apply(); this.#layout(); } else this.#keep(apply);
  }

  #layout() {
    const z = this.zoom;
    let y = GAP;
    for (const sl of this.#slots) { sl.top = y; y += sl.h * z + GAP; }
    const spare = this.#extra ? 0 : Math.max(0, (this.#height - y) / 2);
    if (spare) for (const sl of this.#slots) sl.top += spare;
    const widest = Math.max(0, ...this.#slots.map(p => p.w)) * z + SIDE * 2;
    this.#contentW = Math.max(this.#width, widest);
    this.#content.style.width = this.#contentW + 'px';
    this.#content.style.height = Math.max(this.#height, y) + this.#extra + 'px';
    this.#content.style.setProperty('--iz', String(U / z));
    for (const v of this.mounted.values()) this.#place(v);
    this.#queue();
  }
  #left(sl: { w: number }) { return (this.#contentW - sl.w * this.zoom) / 2; }
  #place(v: PageView) {
    const st = v.el.style, z = this.zoom;
    st.transform = `translate(${this.#left(v)}px, ${this.#slots[v.index].top}px)`;
    st.width = v.w * z + 'px';
    st.height = v.h * z + 'px';
    v.layer.style.transform = v.tint.style.transform = `scale(${z / U})`;
  }

  /** The page position under a screen point; the nearest page if it falls between two. */
  #anchor(cx: number, cy: number) {
    const box = this.#scroller.getBoundingClientRect();
    const x = cx - box.left + this.#scroller.scrollLeft, y = cy - box.top + this.#scroller.scrollTop;
    let i = this.#slots.findIndex(sl => y < sl.top + sl.h * this.zoom + GAP / 2);
    if (i < 0) i = this.#slots.length - 1;
    const sl = this.#slots[i];
    return { id: sl.page.id, i, x: (x - this.#left(sl)) / this.zoom, y: (y - sl.top) / this.zoom };
  }
  #scrollTo(a: { id: string; i: number; x: number; y: number }, cx: number, cy: number) {
    const box = this.#scroller.getBoundingClientRect();
    const sl = this.#slots.find(p => p.page.id === a.id) ?? this.#slots[Math.min(a.i, this.#slots.length - 1)];
    this.#scroller.scrollLeft = this.#left(sl) + a.x * this.zoom - (cx - box.left);
    this.#scroller.scrollTop = sl.top + a.y * this.zoom - (cy - box.top);
  }
  /** Change something about the layout while the middle of the screen stays where it is. */
  #keep(change: () => void) {
    const box = this.#scroller.getBoundingClientRect();
    const cx = box.left + box.width / 2, cy = box.top + box.height / 2;
    if (!this.#slots.length) { change(); this.#layout(); return; }
    const a = this.#anchor(cx, cy), atTop = this.#scroller.scrollTop < 4;
    change();
    this.#layout();
    this.#scrollTo(a, cx, cy);
    // A file starts on its first page, also when it was laid out before the screen's size was known.
    if (atTop) this.#scroller.scrollTop = 0;
  }

  zoomTo(z: number, cx: number, cy: number) {
    const a = this.#anchor(cx, cy);
    this.#setZoom(z);
    this.#layout();
    this.#scrollTo(a, cx, cy);
  }
  #setZoom(z: number) {
    const fit = this.fitZoom();
    this.zoom = clamp(z, Math.min(fit, 0.5) * 0.8, 8);
    this.#fitted = Math.abs(this.zoom / fit - 1) < 0.03;
    if (this.#fitted) this.zoom = fit;
  }
  fit() { this.#keep(() => { this.zoom = this.fitZoom(); this.#fitted = true; }); }

  /** Room below the last page, so that the last lines can be moved clear of the keyboard. */
  setExtra(on: boolean) {
    const extra = on ? Math.round(this.#height * 0.7) : 0;
    if (extra === this.#extra) return;
    const top = this.#scroller.scrollTop, before = this.#slots[0]?.top ?? 0;
    this.#extra = extra;
    this.#layout();
    this.#scroller.scrollTop = top + (this.#slots[0]?.top ?? 0) - before;
  }

  /** Bring an area into view for typing: zoom in enough to read, and keep it in the upper part of the screen. */
  reveal(id: string, r: Rect, opts: { zoom?: number; at?: number } = {}) {
    const sl = this.#slots.find(p => p.page.id === id);
    if (!sl) return;
    if (opts.zoom && opts.zoom > this.zoom * 1.05) { this.#setZoom(opts.zoom); this.#layout(); }
    const z = this.zoom, el = this.#scroller;
    const x = this.#left(sl) + r.x * z, y = sl.top + r.y * z, w = r.w * z, hh = r.h * z;
    const pad = 24;
    let left = el.scrollLeft;
    if (w > this.#width - pad * 2 || x < left + pad) left = x - pad;
    else if (x + w > left + this.#width - pad) left = x + w - this.#width + pad;
    const at = opts.at ?? 0.3;
    const top = y - this.#height * at;
    const comfortable = y - el.scrollTop > 72 && y + hh - el.scrollTop < this.#height * 0.45;
    el.scrollLeft = left;
    if (!comfortable) el.scrollTop = top;
    this.#mountVisible();
    this.#queue();
  }
  /** Zoom at which `size` points of text are comfortable to read while typing. */
  readingZoom(size: number) { return clamp(15 / size, this.fitZoom(), 2.6); }

  goTo(index: number) {
    const sl = this.#slots[index];
    if (sl) { this.#scroller.scrollTop = sl.top - GAP; this.#queue(); }
  }
  /** Index of the page in the middle of the screen. */
  get currentIndex() {
    const mid = this.#scroller.scrollTop + this.#height * 0.45;
    const i = this.#slots.findIndex(sl => mid < sl.top + sl.h * this.zoom + GAP / 2);
    return i < 0 ? this.#slots.length - 1 : i;
  }
  /** The visible part of a page, in points. */
  visibleRect(v: PageView): Rect {
    const top = this.#scroller.scrollTop - this.#slots[v.index].top, left = this.#scroller.scrollLeft - this.#left(v);
    const x = clamp(left / this.zoom, 0, v.w), y = clamp(top / this.zoom, 0, v.h);
    return { x, y, w: clamp((left + this.#width) / this.zoom, 0, v.w) - x, h: clamp((top + this.#height) / this.zoom, 0, v.h) - y };
  }

  hit(cx: number, cy: number): Hit | null {
    for (const view of this.mounted.values()) {
      const b = view.el.getBoundingClientRect();
      if (cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom) return { view, point: this.toPage(view, cx, cy) };
    }
    return null;
  }
  toPage(v: PageView, cx: number, cy: number): Point {
    const b = v.el.getBoundingClientRect();
    return { x: (cx - b.left) / this.zoom, y: (cy - b.top) / this.zoom };
  }
  toScreen(v: PageView, r: Rect): DOMRect {
    const b = v.el.getBoundingClientRect(), z = this.zoom;
    return new DOMRect(b.left + r.x * z, b.top + r.y * z, r.w * z, r.h * z);
  }

  /* ---------- pinch ---------- */

  #pinch(host: HTMLElement) {
    let start: { d: number; zoom: number; a: { id: string; i: number; x: number; y: number } } | null = null;
    const mid = (t: TouchList) => ({ x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 });
    const dist = (t: TouchList) => Math.max(20, Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY));
    host.addEventListener('touchstart', e => {
      if (e.touches.length !== 2) { start = null; return; }
      this.onpinch();
      const m = mid(e.touches);
      start = { d: dist(e.touches), zoom: this.zoom, a: this.#anchor(m.x, m.y) };
    }, { passive: true });
    host.addEventListener('touchmove', e => {
      if (!start || e.touches.length !== 2) return;
      if (e.cancelable) e.preventDefault();
      const m = mid(e.touches);
      this.#setZoom(start.zoom * dist(e.touches) / start.d);
      this.#layout();
      this.#scrollTo(start.a, m.x, m.y);
    }, { passive: false });
    const end = () => { start = null; };
    host.addEventListener('touchend', end);
    host.addEventListener('touchcancel', end);
    host.addEventListener('gesturestart', e => e.preventDefault());
  }

  /* ---------- pages near the screen ---------- */

  #queue() {
    if (this.#frame) return;
    this.#frame = requestAnimationFrame(() => {
      this.#frame = 0;
      if (this.#dead) return;
      this.#mountVisible();
      this.onview();
      clearTimeout(this.#timer);
      this.#timer = window.setTimeout(() => this.#draw(), 90);
    });
  }

  #mountVisible() {
    const top = this.#scroller.scrollTop, near = Math.max(300, this.#height * 0.6);
    this.#slots.forEach((sl, index) => {
      const v = this.mounted.get(sl.page.id);
      const isNear = sl.top + sl.h * this.zoom > top - near && sl.top < top + this.#height + near;
      if (isNear && !v) {
        const layer = h('div', { class: 'layer', style: `width:${sl.w * U}px;height:${sl.h * U}px` });
        const tint = h('div', { class: 'layer tint', style: layer.style.cssText });
        const el = h('div', { class: 'page', 'aria-label': `Page ${index + 1}`, role: 'group' }, layer, tint);
        const view: PageView = {
          id: sl.page.id, src: sl.page.src, turn: sl.page.turn, index, w: sl.w, h: sl.h, el, layer, tint,
          base: null, scale: 0, detail: null, detailKey: '',
        };
        this.mounted.set(view.id, view);
        this.#place(view);
        this.#content.append(el);
        this.onmount(view);
      } else if (!isNear && v && !v.el.contains(document.activeElement)) this.#unmount(v);
    });
  }
  #unmount(v: PageView) {
    if (this.#job?.id === v.id) { this.#job.cancel(); this.#job = null; }
    this.mounted.delete(v.id);
    this.onunmount(v);
    v.el.remove();
    // iOS holds on to canvas memory until the size is zeroed.
    for (const c of [v.base, v.detail]) if (c) c.width = c.height = 0;
  }

  /** Draw what is missing or blurred, one canvas at a time, nearest the middle first. */
  #draw() {
    if (this.#job || this.#dead) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const middle = this.#scroller.scrollTop + this.#height / 2;
    const far = (v: PageView) => Math.abs(this.#slots[v.index].top + (v.h * this.zoom) / 2 - middle);
    const views = [...this.mounted.values()].sort((a, b) => far(a) - far(b));
    const want = this.zoom * dpr;
    for (const v of views) {
      const scale = Math.min(want, Math.sqrt(MAX_PIXELS / (v.w * v.h)));
      // Slightly too sharp is fine; it saves redrawing after zooming out.
      if (!v.base || v.scale < scale * 0.97 || v.scale > scale * 2.2) { this.#drawBase(v, scale); return; }
    }
    for (const v of views) {
      if (v.scale >= want * 0.97) {
        if (v.detail) { v.detail.remove(); v.detail.width = 0; v.detail = null; v.detailKey = ''; }
        continue;
      }
      const clip = this.visibleRect(v);
      if (clip.w < 1 || clip.h < 1) continue;
      const key = [clip.x, clip.y, clip.w, clip.h, want].map(n => n.toFixed(1)).join();
      if (key !== v.detailKey) { this.#drawDetail(v, clip, want, key); return; }
    }
  }
  #start(v: PageView, canvas: HTMLCanvasElement, scale: number, clip: Rect | undefined, use: () => void) {
    const r = this.source.render(v.src, v.turn, canvas, scale, { clip });
    const job = (this.#job = { id: v.id, cancel: r.cancel });
    r.done.then(ok => ok, () => { v.el.classList.add('broken'); return true; }).then(ok => {
      if (this.#job !== job) return;
      this.#job = null;
      if (ok && this.mounted.get(v.id) === v) use();
      if (!this.#dead) this.#draw();
    });
  }
  #drawBase(v: PageView, scale: number) {
    const canvas = h('canvas', { class: 'base' });
    this.#start(v, canvas, scale, undefined, () => {
      if (v.base) { v.base.replaceWith(canvas); v.base.width = 0; } else v.el.prepend(canvas);
      v.base = canvas;
      v.scale = scale;
      v.el.classList.add('drawn');
      this.ondrawn(v);
    });
  }
  #drawDetail(v: PageView, clip: Rect, scale: number, key: string) {
    const canvas = h('canvas', { class: 'detail' });
    this.#start(v, canvas, scale, clip, () => {
      const pc = (n: number, of: number) => (n / of) * 100 + '%';
      canvas.style.cssText = `left:${pc(clip.x, v.w)};top:${pc(clip.y, v.h)};width:${pc(clip.w, v.w)};height:${pc(clip.h, v.h)}`;
      if (v.detail) { v.detail.replaceWith(canvas); v.detail.width = 0; } else v.layer.before(canvas);
      v.detail = canvas;
      v.detailKey = key;
    });
  }
}
