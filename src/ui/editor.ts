import { blankAt, freeSpot } from '../detect/index.ts';
import { clamp, contains, inflate, overlap } from '../geometry.ts';
import {
  BASE, bounds, inkFrom, resizeFrom, uid,
  type Doc, type FieldValue, type ImageItem, type InkItem, type Item, type MarkShape, type TextItem,
} from '../model.ts';
import type { PrintedLine, Source, Widget } from '../pdf/source.ts';
import { store, type Details } from '../store.ts';
import { tick } from '../platform.ts';
import { findGaps, reword, whiteRuns, type Gap } from '../reword.ts';
import { bearing, fitBox, loadFace, measurer } from '../text.ts';
import type { Blank, Point, Rect } from '../types.ts';
import { button, h, icon, s, toast, type IconName } from './dom.ts';
import { Finder } from './finder.ts';
import { colorAround, colorsAt, paintItem, place, px } from './paint.ts';
import { detailsSheet, pagesSheet, readPicture, saveSheet, signSheet } from './sheets.ts';
import { wordAt, type ScannedWord } from '../scan.ts';
import { Viewer, type PageView } from './viewer.ts';

export interface OpenFile { id: string; name: string; bytes: Uint8Array<ArrayBuffer>; source: Source; doc: Doc }
type Mode = 'fill' | 'edit' | 'erase' | 'draw';
type Stop = { page: number; rect: Rect } & ({ blank: Blank } | { widget: Widget });
interface LiveField { widget: Widget; el: HTMLElement; sync: () => void }
/** What is printed at a spot. */
interface Printed { line?: PrintedLine; word?: ScannedWord; picture?: Rect }
/** Something chosen from a sheet that goes where the reader taps next. */
interface Placing { label: string; make: (at: { blank?: Blank; point: Point }) => InkItem | ImageItem }

export const BLACK = '#000000', BLUE = '#1d3fbf', RED = '#c62828';
const PENS = [BLUE, BLACK, RED];
const MARKER = '#ffe14d';
const TOOLS: [Mode | 'sign' | 'pages', string, IconName][] = [
  ['fill', 'Fill', 'fill'], ['edit', 'Edit', 'edit'], ['erase', 'Erase', 'erase'],
  ['sign', 'Sign', 'sign'], ['draw', 'Draw', 'draw'], ['pages', 'Pages', 'pages'],
];

export class Editor {
  readonly el = h('section', { class: 'editor' });
  mode: Mode = 'fill';
  #viewer: Viewer;
  #finder: Finder;
  #doc: Doc;
  #scroller = h('div', { class: 'scroller', tabIndex: 0, 'aria-label': 'Document' });
  #strip = h('div', { class: 'strip' });
  #bar = h('nav', { class: 'bar', 'aria-label': 'Tools' });
  #pill = h('div', { class: 'pill', role: 'toolbar', 'aria-label': 'Text options' });
  #count = h('div', { class: 'count' });
  /** Offers what can be done at the spot that was tapped. */
  #offer = h('div', { class: 'offer', role: 'menu' });
  #showBlanks = true;
  #undo = button('Undo', 'undo', () => { this.finish(); this.#doc.undo(); });
  #redo = button('Redo', 'redo', () => { this.finish(); this.#doc.redo(); });
  #els = new Map<string, Map<string, HTMLElement>>();
  #inputs = new Map<string, Set<LiveField>>();
  #frame: HTMLElement | null = null;

  /** The item being typed into or adjusted. */
  #active: { page: string; id: string; typing: boolean; fresh: boolean; blank?: Blank; line?: PrintedLine; gaps?: Gap[] } | null = null;
  /** The form field that has the focus. */
  #field: { page: string; widget: Widget; el: HTMLElement } | null = null;
  #placing: Placing | null = null;
  #stamp: 'text' | MarkShape = 'text';
  #box: Exclude<MarkShape, 'dot'> | 'dot' = 'tick';
  #textColor = BLACK;
  #pen = { color: BLUE, width: 1.6, marker: false };
  #details: Details = {};
  /** When typing last ended because the focus went elsewhere, usually through the very tap being handled. */
  #endedAt = 0;
  #stroke: { view: PageView; points: Point[]; el: SVGElement } | null = null;
  #rubber: { view: PageView; from: Point; el: HTMLElement } | null = null;
  #offs: (() => void)[] = [];

  constructor(readonly file: OpenFile, readonly exit: () => void) {
    this.#doc = file.doc;
    this.#finder = new Finder(file.source);
    const name = h('button', { type: 'button', class: 'name', onclick: () => this.save() }, h('span', {}, file.name));
    this.el.append(
      h('header', { class: 'top' },
        button('Back to files', 'back', () => this.leave()), name, this.#undo, this.#redo,
        h('button', { type: 'button', class: 'save', onclick: () => this.save() }, 'Save')),
      h('main', { class: 'stage' }, this.#scroller, this.#count, this.#pill, this.#offer),
      this.#strip, this.#bar);
    for (const [id, label, ic] of TOOLS) {
      this.#bar.append(h('button', { type: 'button', 'data-tool': id, onclick: () => this.#tool(id) }, icon(ic), h('span', {}, label)));
    }

    this.#viewer = new Viewer(this.#scroller, file.source);
    this.#viewer.onmount = v => this.#mount(v);
    this.#viewer.onunmount = v => { this.#els.delete(v.id); this.#dropInputs(v); };
    this.#viewer.ondrawn = v => this.#analyse(v);
    this.#viewer.onview = () => { this.#placePill(); this.#showCount(); this.#closeOffer(true); };
    this.#viewer.onresize = () => this.#revealActive();
    this.#viewer.onpinch = () => this.#cancelStroke();
    this.#offs.push(this.#doc.onChange((now, before) => {
      if (now.pages !== before.pages) {
        const shape = (p: typeof now.pages) => p.map(q => q.id + q.turn).join();
        if (shape(now.pages) !== shape(before.pages)) { this.finish(); this.#viewer.setPages(now.pages); }
        for (const v of this.#viewer.mounted.values()) {
          const items = now.pages.find(p => p.id === v.id)?.items;
          if (items !== before.pages.find(p => p.id === v.id)?.items) this.#renderItems(v);
        }
      }
      if (now.fields !== before.fields) for (const set of this.#inputs.values()) for (const i of set) i.sync();
      this.#sync();
    }));

    this.#pointer();
    this.#keys();
    void loadFace({ font: 'sans' }).then(() => { for (const v of this.#viewer.mounted.values()) this.#renderItems(v); });
    void store.details().then(d => { this.#details = d; });
    void store.pref('blanks', true).then(on => { if (!on) this.#toggleBlanks(false); });
    void store.pref<MarkShape>('box', 'tick').then(m => { this.#box = m; this.#renderStrip(); });
    this.setMode('fill');
    this.#sync();
  }

  /** Call once the element is in the document, when sizes are known. */
  start() {
    this.#viewer.setPages(this.#doc.state.pages);
    void this.file.source.measureAll(() => this.#viewer.setPages(this.#doc.state.pages));
  }
  destroy() {
    this.finish();
    this.#offs.forEach(f => f());
    this.#viewer.destroy();
    this.#finder.destroy();
    this.el.remove();
  }
  leave() { this.finish(); this.exit(); }
  /** The system back gesture. True if there was something to step out of here. */
  back(): boolean {
    if (this.#active || this.#field) { this.finish(); return true; }
    if (this.#offer.childElementCount) { this.#closeOffer(); return true; }
    if (this.#placing) { this.#placing = null; this.#renderStrip(); return true; }
    if (this.mode !== 'fill') { this.setMode('fill'); return true; }
    return false;
  }

  #sync() {
    this.#undo.disabled = !this.#doc.canUndo;
    this.#redo.disabled = !this.#doc.canRedo;
  }
  #tool(id: Mode | 'sign' | 'pages') {
    this.finish();
    if (id === 'sign') void this.#sign();
    else if (id === 'pages') void pagesSheet(this.#doc, this.file.source, i => this.#viewer.goTo(i));
    else this.setMode(id);
  }
  setMode(m: Mode) {
    this.finish();
    this.#closeOffer();
    this.#placing = null;
    this.mode = m;
    this.el.dataset.mode = m;
    for (const b of this.#bar.children) b.setAttribute('aria-pressed', String((b as HTMLElement).dataset.tool === m));
    this.#renderStrip();
    for (const v of this.#viewer.mounted.values()) this.#renderHints(v);
  }

  /* ---------- the strip above the tools ---------- */

  #renderStrip() {
    const st = this.#strip;
    const swatch = (c: string, on: boolean, pick: () => void, label: string) =>
      h('button', { type: 'button', class: 'swatch', 'aria-label': label, 'aria-pressed': String(on), style: `--c:${c}`, onclick: () => { pick(); this.#renderStrip(); } });
    if (this.#placing) {
      st.replaceChildren(h('p', {}, this.#placing.label), h('button', { type: 'button', class: 'text', onclick: () => { this.#placing = null; this.#renderStrip(); } }, 'Cancel'));
      return;
    }
    if (this.mode === 'fill') {
      const opt = (id: 'text' | MarkShape, label: string, ic: IconName) => h('button', {
        type: 'button', 'aria-label': label, title: label, 'aria-pressed': String(this.#stamp === id),
        onclick: () => {
          this.#stamp = id;
          if (id !== 'text') { this.#box = id; void store.setPref('box', id); }
          this.#renderStrip();
        },
      }, icon(ic));
      st.replaceChildren(
        h('div', { class: 'row' },
          this.#showBlanks
            ? button('Hide the yellow blanks', 'blanks', () => this.#toggleBlanks(false), { class: 'plain eye', 'aria-pressed': 'true' })
            : h('button', { type: 'button', class: 'text', onclick: () => this.#toggleBlanks(true) }, icon('blanks'), 'Show blanks'),
          this.#showBlanks && h('button', { type: 'button', class: 'text next', 'aria-label': 'Next blank', onclick: () => void this.step(1) }, 'Next', icon('next'))),
        h('div', { class: 'seg', role: 'group', 'aria-label': 'What a tap adds' },
          opt('text', 'Fill in blanks', 'fill'), opt('tick', 'Tick', 'tick'), opt('cross', 'Cross', 'cross'), opt('dot', 'Dot', 'dot')));
    } else if (this.mode === 'edit') {
      st.replaceChildren(h('p', {}, 'Tap printed text or a picture to change it'));
    } else if (this.mode === 'erase') {
      st.replaceChildren(h('p', {}, 'Tap a line of text, or drag over an area'));
    } else {
      const pen = this.#pen;
      const kind = (marker: boolean, label: string, ic: IconName) => h('button', {
        type: 'button', 'aria-label': label, title: label, 'aria-pressed': String(pen.marker === marker),
        onclick: () => { pen.marker = marker; this.#renderStrip(); },
      }, icon(ic));
      st.replaceChildren(
        h('div', { class: 'seg', role: 'group', 'aria-label': 'What to draw with' }, kind(false, 'Pen', 'draw'), kind(true, 'Highlighter', 'marker')),
        pen.marker ? h('p', {}, 'Drag to highlight') : h('div', { class: 'row' },
          ...PENS.map((c, i) => swatch(c, pen.color === c, () => { pen.color = c; }, ['Blue', 'Black', 'Red'][i])),
          h('span', { class: 'gap' }),
          ...[1, 1.6, 3.2].map((w, i) => h('button', {
            type: 'button', class: 'nib', 'aria-label': ['Thin', 'Medium', 'Thick'][i], 'aria-pressed': String(pen.width === w),
            style: `--d:${4 + i * 5}px`, onclick: () => { pen.width = w; this.#renderStrip(); },
          }))));
    }
  }
  #toggleBlanks(on: boolean) {
    this.#showBlanks = on;
    void store.setPref('blanks', on);
    this.finish();
    if (this.mode === 'fill') this.#renderStrip();
    for (const v of this.#viewer.mounted.values()) this.#renderHints(v);
  }
  #showCount() {
    const total = this.#doc.state.pages.length;
    this.#count.textContent = total > 1 ? `${this.#viewer.currentIndex + 1} / ${total}` : '';
  }

  /* ---------- page layers ---------- */

  #mount(v: PageView) {
    v.layer.append(h('div', { class: 'hints' }), h('div', { class: 'items' }), h('div', { class: 'fields' }), h('div', { class: 'top-layer' }));
    this.#els.set(v.id, new Map());
    this.#renderItems(v);
    if (this.#finder.get(v.src, v.turn)) this.#renderHints(v);
    if (this.#active?.page === v.id) this.#showFrame();
  }
  #analyse(v: PageView) {
    void this.#finder.request(v.src, v.turn).then(() => { if (this.#viewer.mounted.get(v.id) === v) this.#renderHints(v); });
  }
  #part(v: PageView, name: string) { return v.layer.querySelector<HTMLElement>(':scope > .' + name)!; }

  #renderItems(v: PageView) {
    const items = this.#doc.page(v.id)?.items ?? [];
    const els = this.#els.get(v.id);
    if (!els) return;
    const wanted: { key: string; it: Item; cover: boolean }[] = items.flatMap(it => [
      ...((it.type === 'text' || it.type === 'image') && it.replaces ? [{ key: it.id + ':cover', it, cover: true }] : []), { key: it.id, it, cover: false }]);
    const used = new Set(wanted.map(w => w.key));
    for (const [k, el] of els) if (!used.has(k)) { el.remove(); els.delete(k); }

    // Put elements in order, touching only those out of place: moving a focused one would drop the keyboard.
    const next = new Map<HTMLElement, ChildNode | null>([v.tint, this.#part(v, 'items')].map(host => [host, host.firstChild]));
    for (const { key, it, cover } of wanted) {
      let el = els.get(key);
      if (!el) els.set(key, (el = h('div', { class: 'cover' })));
      if (cover) {
        const { area, cover: color } = (it as TextItem | ImageItem).replaces!;
        // The edge of a picture on screen bleeds a little past its own box.
        place(el, it.type === 'image' ? inflate(area, 1.1) : area);
        el.style.background = color;
      } else {
        const typing = !!this.#active?.typing && this.#active.id === it.id;
        if (el.dataset.key !== keyOf(it) || typing) { paintItem(el, it, typing); el.dataset.key = keyOf(it); }
      }
      const host = it.type === 'ink' && it.highlight ? v.tint : this.#part(v, 'items');
      const at = next.get(host) ?? null;
      if (el === at) next.set(host, at.nextSibling);
      else host.insertBefore(el, at);
    }
    this.#markFilled(v);
    if (this.#active?.page === v.id) {
      if (this.#doc.item(v.id, this.#active.id)) this.#placeFrame();
      else this.#clearActive();
    }
  }

  #renderHints(v: PageView) {
    const a = this.#finder.get(v.src, v.turn);
    const hints = this.#part(v, 'hints');
    hints.replaceChildren();
    if (!a) return;
    if (this.mode === 'fill' && !a.hasFields && this.#showBlanks) {
      for (const b of a.blanks) {
        const el = h('div', { class: `blank ${b.kind}${b.round ? ' round' : ''}` });
        place(el, b.rect);
        hints.append(el);
      }
      this.#markFilled(v);
    } else if (this.mode === 'edit' || this.mode === 'erase') {
      for (const l of a.lines) {
        const el = h('div', { class: 'printed' });
        place(el, lineArea(l));
        hints.append(el);
      }
      for (const r of a.pictures) {
        const el = h('div', { class: 'printed picture' });
        place(el, r);
        hints.append(el);
      }
    }
    if (!this.#part(v, 'fields').childElementCount) this.#renderWidgets(v, a.widgets);
  }
  /** Blanks that have something written in them stop asking for attention. */
  #markFilled(v: PageView) {
    const a = this.#finder.get(v.src, v.turn);
    if (!a || this.mode !== 'fill' || a.hasFields || !this.#showBlanks) return;
    const items = this.#doc.page(v.id)?.items ?? [];
    const els = this.#part(v, 'hints').children;
    a.blanks.forEach((b, i) => els[i]?.classList.toggle('done', !!occupant(b.rect, items)));
  }

  /* ---------- real form fields ---------- */

  #dropInputs(v: PageView) { this.#inputs.delete(v.id); if (this.#field?.page === v.id) this.#field = null; }

  #renderWidgets(v: PageView, widgets: Widget[]) {
    const host = this.#part(v, 'fields');
    const set = new Set<LiveField>();
    this.#inputs.set(v.id, set);
    for (const w of widgets) {
      const value = (): FieldValue => this.#doc.state.fields[w.name] ?? w.value;
      const change = (val: FieldValue, key = '') => { if (JSON.stringify(val) !== JSON.stringify(value())) this.#doc.setField(w.name, val, key); };
      let el: HTMLElement, sync: () => void;
      if (w.kind === 'text') {
        const input = h(w.multiline ? 'textarea' : 'input', {
          'aria-label': w.label, readOnly: w.readOnly, autocomplete: 'off', spellcheck: false, enterKeyHint: w.multiline ? 'enter' : 'next',
          ...(w.maxLength ? { maxLength: w.maxLength } : {}),
          oninput: () => change(input.value, 'field:' + w.name),
          onfocus: () => this.#focusField(v, w, input),
          onblur: () => this.#blurField(input),
          onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' && !w.multiline) { e.preventDefault(); void this.step(1); } },
        }) as HTMLInputElement;
        const size = w.size || (w.multiline ? 10 : clamp(w.rect.h * 0.62, 6, 12));
        input.style.cssText = `font-size:${px(size)};text-align:${w.align};${w.multiline ? 'line-height:1.2;' : ''}`;
        if (w.comb && w.maxLength) {
          const cell = w.rect.w / w.maxLength;
          input.style.fontFamily = 'Cousine, monospace';
          input.style.letterSpacing = px(cell - size * 0.6);
          input.style.paddingLeft = px((cell - size * 0.6) / 2);
        }
        el = input;
        sync = () => { const t = String(value()); if (input.value !== t) input.value = t; el.classList.toggle('done', !!t); };
      } else if (w.kind === 'check' || w.kind === 'radio') {
        const b = h('button', {
          type: 'button', role: w.kind === 'check' ? 'checkbox' : 'radio', 'aria-label': w.label, disabled: w.readOnly,
          onclick: () => { this.finish(); tick(); change(value() === w.on && w.kind === 'check' ? '' : w.on ?? 'Yes'); },
        }, markSvg2(w.kind));
        el = b;
        sync = () => { const on = !!w.on && value() === w.on; b.setAttribute('aria-checked', String(on)); };
      } else if (w.kind === 'choice') {
        const sel = h('select', {
          'aria-label': w.label, disabled: w.readOnly, multiple: !!w.multiple,
          onchange: () => change(w.multiple ? [...sel.selectedOptions].map(o => o.value) : sel.value),
          onfocus: () => this.#focusField(v, w, sel), onblur: () => this.#blurField(sel),
        }, w.multiple || w.options?.some(o => !o.value.trim()) ? null : h('option', { value: '' }, ''), (w.options ?? []).map(o => h('option', { value: o.value }, o.label)));
        sel.style.fontSize = px(w.size || clamp(w.rect.h * 0.6, 6, 12));
        el = sel;
        sync = () => {
          const val = value();
          if (Array.isArray(val)) for (const o of sel.options) o.selected = val.includes(o.value);
          else sel.value = String(val);
          el.classList.toggle('done', sel.selectedIndex >= 0 && !!sel.value);
        };
      } else {
        el = h('button', { type: 'button', class: 'signhere', onclick: () => void this.#sign(v, w.rect) }, w.value ? '' : 'Sign here');
        sync = () => {};
      }
      el.classList.add('field', w.kind);
      if (w.readOnly) el.classList.add('locked');
      if (w.background) el.style.setProperty('--fill', w.background);
      if (w.border) el.style.boxShadow = `inset 0 0 0 ${px(w.borderWidth ?? 1)} ${w.border}`;
      place(el, w.rect);
      sync();
      set.add({ widget: w, el, sync });
      host.append(el);
    }
  }
  #focusField(v: PageView, widget: Widget, el: HTMLElement) {
    if (this.#active) this.finish();
    this.#field = { page: v.id, widget, el };
    this.#viewer.setExtra(true);
    this.#viewer.reveal(v.id, widget.rect, { zoom: this.#viewer.readingZoom(Math.min(widget.size || 11, 12)) });
    this.#renderPill();
  }
  #blurField(el: HTMLElement) {
    this.#doc.seal();
    if (this.#field?.el === el) { this.#field = null; this.#endedAt = performance.now(); this.#renderPill(); this.#viewer.setExtra(false); }
  }

  /* ---------- tapping ---------- */

  #pointer() {
    const sc = this.#scroller;
    sc.addEventListener('click', e => this.#tap(e));
    sc.addEventListener('pointerdown', e => this.#down(e));
    sc.addEventListener('pointermove', e => this.#move(e));
    sc.addEventListener('pointerup', e => this.#up(e));
    sc.addEventListener('pointercancel', () => this.#cancelStroke());
  }

  #tap(e: MouseEvent) {
    const t = e.target as HTMLElement;
    if (t.closest('.field') || t.closest('.frame')) return;
    if (this.mode === 'draw' || (this.mode === 'erase' && !this.#placing)) return;
    if (this.#active?.typing && t.closest('.item')?.getAttribute('data-id') === this.#active.id) return;
    const wasBusy = this.#closeOffer() || !!this.#active || performance.now() - this.#endedAt < 350;
    const hit = this.#viewer.hit(e.clientX, e.clientY);
    if (!hit) { this.finish(); return; }
    const { view, point } = hit;
    if (this.#finder.get(view.src, view.turn)) this.#tapAt(view, point, wasBusy);
    // A page still being read: the tap waits for it.
    else void this.#finder.request(view.src, view.turn).then(() => { if (this.#viewer.mounted.get(view.id) === view) this.#tapAt(view, point, wasBusy); });
  }
  #tapAt(view: PageView, point: Point, wasBusy: boolean) {
    const a = this.#finder.get(view.src, view.turn);

    if (this.#placing) {
      const blank = a && blankAt(a.blanks.filter(b => b.kind !== 'check'), point);
      const item = this.#placing.make({ blank, point });
      this.#placing = null;
      this.#renderStrip();
      this.#doc.add(view.id, item);
      this.#select(view.id, item.id);
      return;
    }

    if (this.mode === 'edit') {
      const mine = this.#itemAt(view, point, i => i.type === 'text' || i.type === 'image');
      if (mine?.type === 'text') { this.#type(view, mine); return; }
      if (mine) { this.#select(view.id, mine.id); return; }
      const at = this.#printedAt(view, point);
      if (at.line) this.#editPrinted(view, at.line);
      else if (at.word) this.#editScanned(view, at.word);
      else {
        this.finish();
        if (at.picture) this.#offerAt(view, point, at);
        else if (a?.backdrop && !a.lines.length && !(this.#doc.page(view.id)?.items ?? []).some(i => i.type === 'image' && i.replaces)) this.#offerAt(view, point, { picture: a.backdrop });
        else if (!wasBusy) toast('There are no words or pictures to change here.');
      }
      return;
    }

    const blank = a && (this.#showBlanks || a.hasFields) ? blankAt(a.blanks, point) : undefined;
    const item = this.#itemAt(view, point);
    if (item) {
      if (item.type === 'mark' && blank?.kind === 'check') { this.finish(); tick(); this.#doc.remove(view.id, item.id); }
      else if (item.type === 'text') this.#type(view, item);
      else this.#select(view.id, item.id);
      return;
    }
    const stamp = this.#stamp;
    if (blank?.kind === 'check' || stamp !== 'text') {
      this.finish();
      tick();
      const on = blank?.kind === 'check' ? blank.rect : null;
      const size = on ? Math.min(on.w, on.h) * 0.92 : (a?.body ?? 11) * 1.1;
      const c = on ? { x: on.x + on.w / 2, y: on.y + on.h / 2 } : point;
      this.#doc.add(view.id, { id: uid(), type: 'mark', x: c.x - size / 2, y: c.y - size / 2, w: size, h: size, rot: 0, mark: stamp === 'text' ? this.#box : stamp, color: this.#textColor });
      return;
    }
    if (blank) { this.#typeInBlank(view, blank); return; }
    // A tap elsewhere while busy only means "done".
    if (wasBusy) { this.finish(); return; }
    this.#offerAt(view, point, this.#printedAt(view, point), true);
  }

  /** What is printed under a point. */
  #printedAt(v: PageView, p: Point): Printed {
    const a = this.#finder.get(v.src, v.turn);
    if (!a) return {};
    const covered = (this.#doc.page(v.id)?.items ?? []).flatMap(i => (i.type === 'erase' ? [bounds(i)] : (i.type === 'text' || i.type === 'image') && i.replaces ? [i.replaces.area] : []));
    if (covered.some(r => contains(r, p))) return {};
    const line = nearestLine(a.lines, p);
    const picture = a.pictures.filter(r => contains(r, p)).sort((r1, r2) => r1.w * r1.h - r2.w * r2.h)[0];
    const word = !line && !picture && !a.lines.length && a.gray ? wordAt(a.gray, p) ?? undefined : undefined;
    return { line, picture, word };
  }

  /** Ask before adding to bare paper or touching what is printed: a stray tap should change nothing. */
  #offerAt(v: PageView, p: Point, at: Printed, addText = false) {
    const item = (label: string, ic: IconName, run: () => void, title = label) =>
      h('button', { type: 'button', role: 'menuitem', 'aria-label': title, onclick: () => { this.#closeOffer(); run(); } }, icon(ic), h('span', {}, label));
    const kids: Node[] = [];
    if (at.line) kids.push(item('Edit this text', 'edit', () => this.#editPrinted(v, at.line!)));
    else if (at.word) kids.push(item('Change this word', 'edit', () => this.#editScanned(v, at.word!)));
    if (at.picture && !at.line) {
      const area = at.picture;
      const file = h('input', { type: 'file', accept: 'image/*', onchange: () => { const f = file.files?.[0]; this.#closeOffer(); if (f) void this.#replacePicture(v, area, f); } });
      kids.push(h('label', { role: 'menuitem', 'aria-label': 'Replace picture' }, icon('picture'), h('span', {}, 'Replace'), file),
        item('Remove', 'trash', () => {
          tick();
          this.#doc.add(v.id, { id: uid(), type: 'erase', picture: true, ...area, rot: 0, color: colorAround(v.base, v.scale, area) });
        }, 'Remove picture'));
    }
    if (addText) kids.push(item(kids.length ? 'Add text' : 'Add text here', 'fill', () => this.#typeFree(v, p)));
    if (!kids.length) return;
    const o = this.#offer;
    o.replaceChildren(...kids);
    o.classList.add('on');
    const stage = this.#scroller.getBoundingClientRect();
    const spot = this.#viewer.toScreen(v, { ...p, w: 0, h: 0 });
    const x = clamp(spot.x - stage.left - o.offsetWidth / 2, 8, Math.max(8, stage.width - o.offsetWidth - 8));
    let y = spot.y - stage.top - o.offsetHeight - 18;
    if (y < 6) y = spot.y - stage.top + 22;
    o.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    this.#offerScroll = [this.#scroller.scrollLeft, this.#scroller.scrollTop];
  }
  #offerScroll = [0, 0];
  /** Returns whether it was open. While scrolling, small movements leave it be. */
  #closeOffer(ifMoved = false): boolean {
    const o = this.#offer;
    if (!o.childElementCount) return false;
    if (ifMoved && Math.hypot(this.#scroller.scrollLeft - this.#offerScroll[0], this.#scroller.scrollTop - this.#offerScroll[1]) < 24) return false;
    o.classList.remove('on');
    o.replaceChildren();
    return true;
  }

  async #replacePicture(v: PageView, area: Rect, f: File) {
    try {
      const pic = await readPicture(f, false);
      const k = Math.min(area.w / pic.w, area.h / pic.h), w = pic.w * k, hh = pic.h * k;
      const item: ImageItem = {
        id: uid(), type: 'image', src: pic.src, rot: 0, x: area.x + (area.w - w) / 2, y: area.y + (area.h - hh) / 2, w, h: hh,
        replaces: { area, cover: colorAround(v.base, v.scale, area) },
      };
      this.#doc.add(v.id, item);
      this.#select(v.id, item.id);
    } catch { toast('That picture couldn’t be read.'); }
  }

  #itemAt(v: PageView, p: Point, ok: (i: Item) => boolean = () => true): Item | undefined {
    const items = this.#doc.page(v.id)?.items ?? [];
    const slop = 5 / this.#viewer.zoom;
    return topmost(items, i => i.type !== 'erase' && ok(i) && contains(bounds(i), p, i.type === 'ink' && i.highlight ? 0 : slop));
  }

  /* ---------- typing ---------- */

  #typeInBlank(v: PageView, b: Blank) {
    const existing = occupant(b.rect, this.#doc.page(v.id)?.items ?? []);
    if (existing?.type === 'text') { this.#type(v, existing, b); return; }
    const comb = b.kind === 'comb' && b.cells && b.cells.length > 2;
    const font = comb ? 'mono' : 'sans';
    const cell = comb ? (b.cells!.at(-1)! - b.cells![0]) / (b.cells!.length - 1) : undefined;
    const size = cell ? Math.min(b.size + 1, cell / 0.62) : b.size;
    const base = b.multiline ? b.rect.y + 2 + BASE[font] * size : b.baseline ?? b.rect.y + b.rect.h * 0.75;
    this.#begin(v, {
      id: uid(), type: 'text', text: '', rot: 0, size, font, color: this.#textColor,
      x: comb ? b.cells![0] : b.rect.x + Math.min(2.5, b.rect.w * 0.05), y: base - BASE[font] * size,
      w: b.multiline ? b.rect.w - 5 : 1, h: size * 1.2,
      ...(b.multiline ? { wrap: true } : {}), ...(cell ? { cell } : {}),
    }, b);
  }
  #typeFree(v: PageView, p: Point) {
    const a = this.#finder.get(v.src, v.turn);
    const spot = a?.gray ? freeSpot(a.gray, a.lines, p) : { x: p.x, baseline: p.y + 4, size: a?.body ?? 11 };
    this.#begin(v, {
      id: uid(), type: 'text', text: '', rot: 0, size: spot.size, font: 'sans', color: this.#textColor,
      x: spot.x, y: spot.baseline - BASE.sans * spot.size, w: 1, h: spot.size * 1.2,
    });
  }
  #editPrinted(v: PageView, l: PrintedLine) {
    const area = lineArea(l);
    const { paper, ink } = colorsAt(v.base, v.scale, area);
    const face = { font: l.font, bold: l.bold, italic: l.italic };
    void loadFace(face);
    // Some files draw letters without saying which they are, so there is nothing to start from.
    const readable = !/[\0-\x08\x0e-\x1f\ufffd\ue000-\uf8ff]/.test(l.str), was = readable ? l.str : '';
    const natural = measurer(face)(was) * l.size;
    this.#begin(v, {
      id: uid(), type: 'text', text: was, rot: 0, size: l.size, color: ink, ...face,
      stretch: clamp(natural ? l.w / natural : 1, 0.75, 1.3),
      x: l.x, y: l.y + 0.8 * l.size - BASE[l.font] * l.size, w: l.w, h: l.size * 1.2,
      replaces: { area, cover: paper, was },
    });
    if (!readable) toast('This file hides what its letters are. Type what the line should say.');
    else if (this.#active) { this.#active.line = l; this.#active.gaps = this.#gaps(v, l); }
  }
  /** On a scan there is no text to change, so the word is covered and typed anew. */
  #editScanned(v: PageView, w: ScannedWord) {
    const { paper, ink } = colorsAt(v.base, v.scale, w.rect);
    this.#begin(v, {
      id: uid(), type: 'text', text: '', rot: 0, size: w.size, color: ink, font: 'sans',
      x: w.rect.x + 0.8, y: w.baseline - BASE.sans * w.size, w: 1, h: w.size * 1.2,
      replaces: { area: w.rect, cover: paper, was: '' },
    });
    toast('This page is a picture. Type what the word should say.');
  }
  /** Where the printed words of a line are apart, read off the page picture. */
  #gaps(v: PageView, l: PrintedLine): Gap[] {
    if (!v.base) return [];
    // From the capitals down to the baseline: an underline below would hide the gaps.
    const x = Math.max(0, Math.floor(l.x * v.scale)), y = Math.max(0, Math.floor((l.y + 0.08 * l.size) * v.scale));
    const w = Math.min(v.base.width - x, Math.ceil(l.w * v.scale)), hh = Math.min(v.base.height - y, Math.ceil(0.7 * l.size * v.scale));
    if (w < 2 || hh < 2) return [];
    try {
      const img = v.base.getContext('2d')!.getImageData(x, y, w, hh);
      return findGaps(l.str, l.anchors, measurer(l), whiteRuns(img, x / v.scale, v.scale, 0.12 * l.size), l.size);
    } catch { return []; }
  }
  /** Give back the printed words that didn't change. */
  #keepWords(it: TextItem, l: PrintedLine, gaps: Gap[]): TextItem {
    if (!it.replaces || it.text.includes('\n') || this.#sized === it.id || Math.abs(it.x - l.x) > 0.01) return it;
    const m = measurer(it), stretch = it.stretch ?? 1;
    const r = reword(it.replaces.was, it.text, l, it.replaces.area, gaps, t => m(t) * it.size * stretch);
    if (!r) return it;
    // Gaps end where ink begins, which is a little after where the character does.
    const x = r.x === l.x ? r.x : r.x - bearing(it, r.was[0] ?? r.text[0]) * it.size;
    return fitBox({ ...it, text: r.text, x, stretch: stretch * r.squeeze, replaces: { ...it.replaces, area: r.area, was: r.was } });
  }
  #begin(v: PageView, it: TextItem, blank?: Blank) {
    this.finish();
    const item = fitBox(it);
    this.#doc.add(v.id, item, 'type:' + item.id);
    this.#type(v, item, blank, true);
  }

  #type(v: PageView, it: TextItem, blank?: Blank, fresh = false) {
    if (this.#active?.id === it.id && this.#active.typing) return;
    if (!fresh) this.finish();
    if (!blank) {
      // Coming back to a filled blank: keep its limits, so that text still shrinks to fit.
      const a = this.#finder.get(v.src, v.turn);
      blank = it.replaces ? undefined : a?.blanks.find(b => b.kind !== 'check' && overlap(b.rect, bounds(it)) > 0.5 * it.w * it.h * 0.8);
    }
    this.#active = { page: v.id, id: it.id, typing: true, fresh, blank };
    const el = this.#els.get(v.id)!.get(it.id)!;
    const ink = el.firstElementChild as HTMLElement;
    paintItem(el, it, true);
    ink.textContent = it.text;
    const wraps = it.wrap || !blank;
    try { ink.contentEditable = 'plaintext-only'; } catch { ink.contentEditable = 'true'; }
    ink.setAttribute('role', 'textbox');
    ink.setAttribute('aria-label', 'Text');
    ink.spellcheck = false;
    ink.setAttribute('autocapitalize', it.cell ? 'characters' : 'sentences');
    ink.enterKeyHint = blank && !blank.multiline ? 'next' : 'enter';
    ink.oninput = () => this.#typed(ink);
    ink.onkeydown = e => {
      if (e.key === 'Enter' && !e.isComposing) {
        if (!wraps && !e.shiftKey) { e.preventDefault(); void this.step(1); }
      } else if (e.key === 'Escape') { e.preventDefault(); this.finish(); } else if (e.key === 'Tab') { e.preventDefault(); void this.step(e.shiftKey ? -1 : 1); }
    };
    ink.onpaste = e => {
      e.preventDefault();
      const text = e.clipboardData?.getData('text/plain') ?? '';
      insertText(wraps ? text.replace(/\r\n?/g, '\n') : text.replace(/\s+/g, ' ').trim());
    };
    ink.onblur = () => { if (this.#active?.id === it.id && this.#active.typing) { this.#endedAt = performance.now(); this.finish(); } };
    ink.focus({ preventScroll: true });
    const sel = getSelection();
    sel?.selectAllChildren(ink);
    sel?.collapseToEnd();
    this.#viewer.setExtra(true);
    this.#showFrame();
    this.#renderPill();
    this.#revealActive(true);
    this.#hintActive();
  }

  #typed(ink: HTMLElement) {
    const act = this.#active;
    const it = act && (this.#doc.item(act.page, act.id) as TextItem | undefined);
    if (!act || !it) return;
    let text = (ink.innerText ?? '').replace(/\n$/, '');
    if (act.blank?.kind === 'comb' && text.length > act.blank.cells!.length - 1) {
      text = text.slice(0, act.blank.cells!.length - 1);
      ink.textContent = text;
      getSelection()?.selectAllChildren(ink);
      getSelection()?.collapseToEnd();
    }
    this.#doc.update(act.page, this.#fitBlank({ ...it, text }, act.blank), 'type:' + it.id);
    this.#placePill();
  }
  /** Shrink text that outgrows its blank, and let it grow back, keeping the baseline. */
  #fitBlank(it: TextItem, blank?: Blank): TextItem {
    const cap = blank && !it.cell && this.#sized !== it.id ? blank.size : it.size;
    if (!blank || it.cell || this.#sized === it.id) return fitBox(it);
    if (it.wrap) {
      let next = fitBox({ ...it, size: cap });
      while (next.h > blank.rect.h && next.size > 6) next = fitBox({ ...next, size: next.size - 0.5 });
      return next;
    }
    const need = measurer(it)(it.text) * cap, room = blank.rect.x + blank.rect.w - it.x - 1;
    const size = need > room ? Math.max(6, (cap * room) / need) : cap;
    return fitBox({ ...it, size, y: it.y + BASE[it.font] * (it.size - size) });
  }
  /** The item whose size was set by hand, and so is no longer fitted. */
  #sized = '';

  #select(page: string, id: string) {
    if (this.#active?.id === id && !this.#active.typing) return;
    this.finish();
    this.#active = { page, id, typing: false, fresh: false };
    this.#showFrame();
    this.#renderPill();
  }

  /** Stop typing or adjusting, and tidy up what was left empty. */
  finish() {
    if (this.#field) { const el = this.#field.el; this.#field = null; el.blur(); this.#viewer.setExtra(false); this.#renderPill(); }
    const act = this.#active;
    if (!act) return;
    this.#clearActive();
    if (!act.typing) return;
    const it = this.#doc.item(act.page, act.id) as TextItem | undefined;
    const el = this.#els.get(act.page)?.get(act.id);
    const ink = el?.firstElementChild as HTMLElement | undefined;
    if (ink) {
      ink.onblur = null;
      ink.contentEditable = 'false';
      ink.removeAttribute('role');
      ink.blur();
    }
    this.#viewer.setExtra(false);
    if (!it) return;
    const pointless = it.replaces ? it.text === it.replaces.was && act.fresh : !it.text.trim();
    if (pointless) { if (this.#doc.isNew(act.page, act.id)) this.#doc.drop(); else this.#doc.remove(act.page, act.id); }
    else {
      const done = act.line && act.fresh ? this.#keepWords(it, act.line, act.gaps ?? []) : it;
      if (done !== it) this.#doc.update(act.page, done, 'type:' + it.id);
      this.#doc.seal();
      if (el) { paintItem(el, done, false); el.dataset.key = keyOf(done); }
    }
  }
  /** Finish, and go back to seeing the whole page. */
  #done() {
    this.finish();
    if (!this.#viewer.isFit) this.#viewer.fit();
  }
  #clearActive() {
    this.#active = null;
    this.#frame?.remove();
    this.#frame = null;
    this.#pill.replaceChildren();
    this.#pill.classList.remove('on');
    this.el.querySelector('.blank.now')?.classList.remove('now');
  }
  #hintActive() {
    const act = this.#active, v = act && this.#viewer.mounted.get(act.page);
    if (!act?.blank || !v) return;
    const i = this.#finder.get(v.src, v.turn)?.blanks.indexOf(act.blank) ?? -1;
    if (this.mode === 'fill') this.#part(v, 'hints').children[i]?.classList.add('now');
  }

  #revealActive(zoom = false) {
    const f = this.#field;
    if (f) { this.#viewer.reveal(f.page, f.widget.rect); return; }
    const act = this.#active;
    const it = act && this.#doc.item(act.page, act.id);
    if (!act?.typing || !it) return;
    const r = act.blank ? { ...act.blank.rect, h: Math.min(act.blank.rect.h, 60) } : bounds(it);
    // Start from the left edge of a wide blank rather than its middle.
    const wide = { ...r, w: Math.min(r.w, 160) };
    this.#viewer.reveal(act.page, wide, zoom ? { zoom: this.#viewer.readingZoom(Math.max((it as TextItem).size, 8)) } : {});
  }

  /* ---------- moving from blank to blank ---------- */

  #stops(index: number): Stop[] | null {
    const p = this.#doc.state.pages[index];
    const a = p && this.#finder.get(p.src, p.turn);
    if (!a) return null;
    const list: Stop[] = a.widgets.filter(w => !w.readOnly && (w.kind === 'text' || w.kind === 'choice')).map(widget => ({ page: index, rect: widget.rect, widget }));
    if (!a.hasFields) list.push(...a.blanks.filter(b => b.kind !== 'check').map(blank => ({ page: index, rect: blank.rect, blank })));
    return list.sort((s1, s2) => {
      const dy = s1.rect.y + s1.rect.h - (s2.rect.y + s2.rect.h);
      return Math.abs(dy) < 6 ? s1.rect.x - s2.rect.x : dy;
    });
  }
  async step(dir: 1 | -1) {
    if (this.mode !== 'fill') this.setMode('fill');
    if (!this.#showBlanks) this.#toggleBlanks(true);
    const pages = this.#doc.state.pages;
    const act = this.#active, f = this.#field;
    const it = act && this.#doc.item(act.page, act.id);
    const page = act?.page ?? f?.page;
    let i = page ? pages.findIndex(p => p.id === page) : this.#viewer.currentIndex;
    const v = this.#viewer.mounted.get(pages[i].id);
    const here: Rect | null = f?.widget.rect ?? act?.blank?.rect ?? (it ? bounds(it) : null);
    const seen = !here && v ? this.#viewer.visibleRect(v).y : 0;
    const after = (r: Rect) => {
      if (!here) return dir > 0 ? r.y + r.h > seen : false;
      const dy = r.y + r.h - (here.y + here.h);
      return Math.abs(dy) < 6 ? (r.x - here.x) * dir > 1 : dy * dir > 0;
    };
    for (let n = 0; i >= 0 && i < pages.length; i += dir, n++) {
      let stops = this.#stops(i);
      if (!stops) {
        await this.#finder.request(pages[i].src, pages[i].turn);
        stops = this.#stops(i) ?? [];
      }
      if (n === 0) stops = stops.filter(st => after(st.rect));
      if (dir > 0) stops = stops.filter(st => !this.#filled(st, i));
      const stop = dir > 0 ? stops[0] : stops.at(-1);
      if (stop) { this.#goTo(pages[i].id, stop); return; }
    }
    if (dir < 0) return;
    const any = pages.some(p => { const a = this.#finder.get(p.src, p.turn); return a && (a.widgets.length || a.blanks.length); });
    this.#done();
    toast(any ? 'No more blanks after this one.' : 'No blanks found. Tap anywhere on the page to type.', any ? { label: 'Save', run: () => this.save() } : undefined);
  }
  #filled(st: Stop, i: number) {
    if ('widget' in st) { const val = this.#doc.state.fields[st.widget.name] ?? st.widget.value; return val.toString().length > 0; }
    return !!occupant(st.rect, this.#doc.state.pages[i].items);
  }
  #goTo(pageId: string, st: Stop) {
    this.#viewer.reveal(pageId, st.rect);
    const v = this.#viewer.mounted.get(pageId);
    if (!v) return;
    if ('blank' in st) this.#typeInBlank(v, st.blank);
    else {
      this.#renderHints(v);
      for (const i of this.#inputs.get(pageId) ?? []) if (i.widget === st.widget) i.el.focus({ preventScroll: true });
    }
  }

  /* ---------- the frame around the active item ---------- */

  #showFrame() {
    const act = this.#active, v = act && this.#viewer.mounted.get(act.page);
    if (!act || !v) return;
    this.#frame?.remove();
    const grip = h('div', { class: 'grip', 'aria-hidden': 'true' }, icon('move'));
    const size = h('div', { class: 'size', 'aria-hidden': 'true' }, icon('resize'));
    this.#frame = h('div', { class: 'frame ' + (act.typing ? 'typing' : 'solid') }, grip, size);
    this.#part(v, 'top-layer').append(this.#frame);
    this.#placeFrame();
    const keep = (e: Event) => e.preventDefault(); // keeps the keyboard up
    this.#frame.addEventListener('mousedown', keep);
    size.addEventListener('pointerdown', e => this.#drag(e, size, 'size'));
    (act.typing ? grip : this.#frame).addEventListener('pointerdown', e => { if (!size.contains(e.target as Node)) this.#drag(e, this.#frame!, 'move'); });
  }
  #placeFrame() {
    const act = this.#active, it = act && this.#doc.item(act.page, act.id);
    if (this.#frame && it) place(this.#frame, it, it.rot);
  }
  #drag(e: PointerEvent, handle: HTMLElement, what: 'move' | 'size') {
    const act = this.#active, v = act && this.#viewer.mounted.get(act.page);
    const from = act && this.#doc.item(act.page, act.id);
    if (!act || !v || !from) return;
    e.preventDefault();
    e.stopPropagation();
    handle.setPointerCapture(e.pointerId);
    const p0 = this.#viewer.toPage(v, e.clientX, e.clientY);
    const key = 'drag:' + uid();
    if (what === 'size') this.#sized = from.id;
    const move = (m: PointerEvent) => {
      const p = this.#viewer.toPage(v, m.clientX, m.clientY);
      const dx = p.x - p0.x, dy = p.y - p0.y;
      this.#doc.update(v.id, what === 'move' ? moved(from, clamp(dx, -from.x - from.w + 8, v.w - from.x - 8), clamp(dy, -from.y - from.h + 8, v.h - from.y - 8)) : sized(from, dx, dy), key);
      this.#placePill();
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      this.#doc.seal();
      if (act.typing && what === 'move') act.blank = undefined;
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  }

  /* ---------- the floating options ---------- */

  #renderPill() {
    const act = this.#active, f = this.#field;
    const it = act && this.#doc.item(act.page, act.id);
    const pill = this.#pill;
    if (!it && !f) { pill.classList.remove('on'); pill.replaceChildren(); return; }
    const set = (change: Partial<TextItem>) => {
      const now = act && (this.#doc.item(act.page, act.id) as TextItem | undefined);
      if (!now) return;
      const next = { ...now, ...change };
      if (change.size) { next.y = now.y + BASE[now.font] * (now.size - next.size); this.#sized = now.id; }
      this.#doc.update(act!.page, fitBox(next), change.size ? 'size:' + now.id : '');
      this.#renderPill();
    };
    const kids: (Node | null)[] = [];
    if (f || (act?.typing && this.mode === 'fill')) kids.push(button('Previous blank', 'prev', () => void this.step(-1)), button('Next blank', 'next', () => void this.step(1)));
    if (it?.type === 'text') {
      kids.push(
        button('Smaller', 'smaller', () => set({ size: Math.max(5, Math.round((it.size - 1) * 2) / 2) })),
        button('Bigger', 'bigger', () => set({ size: Math.min(72, Math.round((it.size + 1) * 2) / 2) })));
    }
    if (it && it.type !== 'erase' && it.type !== 'image' && !(it.type === 'ink' && it.highlight)) {
      kids.push(h('button', {
        type: 'button', class: 'swatch', 'aria-label': 'Colour', title: 'Colour', style: `--c:${it.color}`,
        onclick: () => {
          const color = [BLACK, BLUE, RED][([BLACK, BLUE, RED].indexOf(it.color) + 1) % 3];
          if (it.type === 'text' && !it.replaces) this.#textColor = color;
          this.#doc.update(act!.page, { ...this.#doc.item(act!.page, it.id)!, color } as Item);
          this.#renderPill();
        },
      }));
    }
    if (it) {
      if (!act!.typing) {
        kids.push(button('Duplicate', 'copy', () => {
          const twin = { ...this.#doc.item(act!.page, it.id)!, id: uid() } as Item;
          twin.x += 12; twin.y += 12;
          this.#doc.add(act!.page, twin);
          this.#select(act!.page, twin.id);
        }));
      }
      // While filling in, clearing the text does the same, and the room is better spent on the shortcuts.
      if (!(act!.typing && this.mode === 'fill')) kids.push(button('Delete', 'trash', () => {
        const { page, id, fresh } = act!;
        if (it.type === 'text' && it.replaces && !fresh) {
          // Deleting replaced text means the printed words come back.
          this.#clearActive();
          this.#viewer.setExtra(false);
          this.#doc.remove(page, id);
          return;
        }
        if (fresh) this.finish();
        this.#clearActive();
        this.#viewer.setExtra(false);
        this.#doc.remove(page, id);
      }));
    }
    const chips: Node[] = [];
    if ((act?.typing && it?.type === 'text' && !it.replaces) || f?.widget.kind === 'text') {
      const chip = (label: string, text: string) => h('button', { type: 'button', class: 'chip', onclick: () => insertText(text) }, label);
      chips.push(chip('Today', new Date().toLocaleDateString()));
      for (const [label, text] of Object.entries(this.#details)) if (text) chips.push(chip(text.length > 18 ? label : text, text));
      chips.push(h('button', { type: 'button', class: 'chip add', onclick: () => void this.#editDetails() }, 'My details…'));
    }
    pill.replaceChildren(h('div', { class: 'tools' }, ...kids.filter(k => k !== null), ...chips), button('Done', null, () => this.#done(), { class: 'done', text: 'Done' }));
    pill.classList.add('on');
    this.#placePill();
  }
  /** Keep the options right above what is being edited, wherever the keyboard may be. */
  #placePill() {
    const pill = this.#pill;
    if (!pill.classList.contains('on')) return;
    const act = this.#active, f = this.#field;
    const v = this.#viewer.mounted.get((act?.page ?? f?.page)!);
    const it = act && this.#doc.item(act.page, act.id);
    const r = f?.widget.rect ?? (it && bounds(it));
    if (!v || !r) return;
    const stage = this.#scroller.getBoundingClientRect();
    const b = this.#viewer.toScreen(v, r);
    const ph = pill.offsetHeight, pw = pill.offsetWidth, gap = act ? 30 : 12;
    let y = b.top - stage.top - ph - gap;
    if (y < 6) y = b.bottom - stage.top + gap;
    y = clamp(y, 6, stage.height - ph - 6);
    const x = clamp(b.left + b.width / 2 - stage.left - pw / 2, 8, Math.max(8, stage.width - pw - 8));
    pill.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }
  async #editDetails() {
    this.finish();
    await detailsSheet(this.#details);
    this.#details = await store.details();
  }

  /* ---------- drawing and erasing ---------- */

  #down(e: PointerEvent) {
    if (e.button !== 0 || !e.isPrimary || this.#placing) return;
    if ((this.mode !== 'draw' && this.mode !== 'erase') || (e.target as HTMLElement).closest('.frame')) return;
    if (this.#active) { this.finish(); return; }
    const hit = this.#viewer.hit(e.clientX, e.clientY);
    if (!hit) return;
    const { view, point } = hit;
    e.preventDefault();
    this.#scroller.setPointerCapture(e.pointerId);
    const top = this.#part(view, 'top-layer');
    if (this.mode === 'erase') {
      const el = h('div', { class: 'rubber' });
      top.append(el);
      this.#rubber = { view, from: point, el };
    } else {
      const { color, width, marker } = this.#pen;
      const el = s('svg', { class: 'live', viewBox: `0 0 ${view.w} ${view.h}` },
        s('path', { fill: 'none', stroke: marker ? MARKER : color, 'stroke-width': marker ? 13 : width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
      (marker ? view.tint : top).append(el);
      this.#stroke = { view, points: [point], el };
      this.#drawLive();
    }
  }
  #move(e: PointerEvent) {
    if (!e.isPrimary) return;
    if (this.#stroke) {
      const { view, points } = this.#stroke;
      for (const c of e.getCoalescedEvents?.() ?? [e]) {
        const p = this.#viewer.toPage(view, c.clientX, c.clientY), last = points[points.length - 1];
        if (Math.hypot(p.x - last.x, p.y - last.y) * this.#viewer.zoom > 1.2) points.push(p);
      }
      this.#drawLive();
    } else if (this.#rubber) {
      const { view, from, el } = this.#rubber;
      place(el, rectOf(from, this.#viewer.toPage(view, e.clientX, e.clientY), view));
    }
  }
  #drawLive() {
    const { points, el } = this.#stroke!;
    // A highlighter is for lines of text: hold it level when it nearly is.
    const pts = this.#pen.marker ? level(points) : points;
    el.firstElementChild!.setAttribute('d', pts.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join('') + (pts.length === 1 ? 'h.01' : ''));
  }
  #up(e: PointerEvent) {
    if (!e.isPrimary) return;
    if (this.#stroke) {
      const { view, points, el } = this.#stroke;
      this.#stroke = null;
      el.remove();
      const { color, width, marker } = this.#pen;
      this.#doc.add(view.id, inkFrom([marker ? level(points) : points], marker ? 13 : width, marker ? MARKER : color, marker));
    } else if (this.#rubber) {
      const { view, from, el } = this.#rubber;
      this.#rubber = null;
      el.remove();
      const to = this.#viewer.toPage(view, e.clientX, e.clientY);
      const r = rectOf(from, to, view);
      if (Math.max(r.w, r.h) * this.#viewer.zoom < 10) { this.#eraseTap(view, to); return; }
      if (r.w < 1 || r.h < 1) return;
      this.#erase(view, r);
    }
  }
  #eraseTap(v: PageView, p: Point) {
    const items = this.#doc.page(v.id)?.items ?? [];
    const mine = topmost(items, i => contains(bounds(i), p, 4 / this.#viewer.zoom));
    if (mine) { this.#doc.remove(v.id, mine.id); return; }
    const line = nearestLine(this.#finder.get(v.src, v.turn)?.lines ?? [], p);
    if (line) this.#erase(v, lineArea(line));
  }
  #erase(v: PageView, r: Rect) {
    tick();
    this.#doc.add(v.id, { id: uid(), type: 'erase', ...r, rot: 0, color: colorsAt(v.base, v.scale, r).paper });
  }
  #cancelStroke() {
    this.#stroke?.el.remove();
    this.#rubber?.el.remove();
    this.#stroke = null;
    this.#rubber = null;
  }

  /* ---------- signatures and pictures ---------- */

  async #sign(v?: PageView, into?: Rect) {
    const pick = await signSheet();
    if (!pick) return;
    if (this.mode !== 'fill') this.setMode('fill');
    const make = (box: Rect): InkItem | ImageItem => 'src' in pick
      ? { id: uid(), type: 'image', src: pick.src, rot: 0, ...box }
      : { id: uid(), type: 'ink', rot: 0, color: pick.color, strokes: pick.strokes, vw: pick.vw, vh: pick.vh, width: pick.width, ...box };
    const ratio = 'src' in pick ? pick.w / pick.h : pick.vw / pick.vh;
    /** The largest box of the right shape within w×h, standing on `bottom` and starting at `x`. */
    const stand = (x: number, bottom: number, w: number, hh: number): Rect => {
      const height = Math.min(hh, w / ratio);
      return { x, y: bottom - height, w: height * ratio, h: height };
    };
    if (v && into) {
      const item = make(stand(into.x + 2, into.y + into.h - 1, into.w - 4, into.h - 2));
      this.#doc.add(v.id, item);
      this.#select(v.id, item.id);
      return;
    }
    const photo = 'src' in pick && !pick.signature;
    this.#placing = {
      label: photo ? 'Tap where the picture goes' : 'Tap where you want to sign',
      make: ({ blank, point }) => {
        if (blank && !photo) {
          const base = (blank.baseline ?? blank.rect.y + blank.rect.h) + 3;
          return make(stand(blank.rect.x + 4, base, blank.rect.w - 8, Math.max(26, Math.min(blank.rect.h, 40))));
        }
        const r = stand(0, 0, photo ? 200 : 150, photo ? 200 : 44);
        return make({ ...r, x: Math.max(4, point.x - r.w / 2), y: Math.max(4, point.y - r.h / 2) });
      },
    };
    this.#renderStrip();
  }

  save() { this.finish(); void saveSheet(this.file, name => { this.file.name = name; this.el.querySelector('.name span')!.textContent = name; }); }

  #keys() {
    const on = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement).closest?.('input,textarea,select,[contenteditable]:not([contenteditable=false])');
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); this.save(); }
      if (typing || document.querySelector('dialog[open]')) return;
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); this.finish(); if (e.shiftKey) this.#doc.redo(); else this.#doc.undo(); }
      else if (e.key === 'Escape') this.back();
      else if ((e.key === 'Delete' || e.key === 'Backspace') && this.#active) { const { page, id } = this.#active; this.#clearActive(); this.#doc.remove(page, id); }
    };
    window.addEventListener('keydown', on);
    this.#offs.push(() => window.removeEventListener('keydown', on));
    // Taps on the options must not take the focus, and with it the keyboard, from the text.
    this.#pill.addEventListener('mousedown', e => e.preventDefault());
  }
}

/* ---------- helpers ---------- */

const keys = new WeakMap<Item, string>();
let serial = 0;
/** Items are immutable, so identity tells whether an element is up to date. */
const keyOf = (it: Item) => { let k = keys.get(it); if (!k) keys.set(it, (k = String(++serial))); return k; };

const topmost = (items: readonly Item[], ok: (i: Item) => boolean) => [...items].reverse().find(ok);

/** Printed text with its ascenders and descenders. */
const lineArea = (l: PrintedLine): Rect => ({ x: l.x - 0.5, y: l.y - 0.06 * l.size, w: l.w + 1, h: l.size * 1.1 });

function nearestLine(lines: PrintedLine[], p: Point): PrintedLine | undefined {
  let best: PrintedLine | undefined, far = 9;
  for (const l of lines) {
    const dx = Math.max(l.x - p.x, 0, p.x - l.x - l.w), dy = Math.max(l.y - p.y, 0, p.y - l.y - l.h);
    const d = Math.hypot(dx, dy);
    if (d < far) { far = d; best = l; }
  }
  return best;
}

/** The item written into a blank, if any. */
function occupant(r: Rect, items: readonly Item[]): Item | undefined {
  return items.find(i => {
    if (i.type === 'erase' || (i.type === 'ink' && i.highlight)) return false;
    const b = bounds(i);
    return overlap(r, b) > 0.35 * Math.min(r.w * r.h, b.w * b.h);
  });
}

function moved(it: Item, dx: number, dy: number): Item { return { ...it, x: it.x + dx, y: it.y + dy }; }

function sized(it: Item, dx: number, dy: number): Item {
  // The drag as seen from the item's own, possibly rotated, frame.
  const [ax, ay] = ({ 0: [dx, dy], 90: [dy, -dx], 180: [-dx, -dy], 270: [-dy, dx] } as const)[it.rot];
  if (it.type === 'text') {
    if (it.wrap) return fitBox({ ...it, w: Math.max(it.size * 2, it.w + ax) });
    const k = Math.max((it.w + ax) / it.w, (it.h + ay) / it.h);
    const size = clamp(Math.round(it.size * k * 2) / 2, 5, 96);
    return fitBox({ ...it, size, ...(it.cell ? { cell: (it.cell * size) / it.size } : {}) });
  }
  if (it.type === 'erase') return resizeFrom(it, Math.max(3, it.w + ax), Math.max(3, it.h + ay));
  const k = Math.max(6 / Math.min(it.w, it.h), (it.w + ax) / it.w, (it.h + ay) / it.h);
  return resizeFrom(it, it.w * k, it.h * k);
}

function rectOf(a: Point, b: Point, v: PageView): Rect {
  const x1 = clamp(Math.min(a.x, b.x), 0, v.w), y1 = clamp(Math.min(a.y, b.y), 0, v.h);
  return { x: x1, y: y1, w: clamp(Math.max(a.x, b.x), 0, v.w) - x1, h: clamp(Math.max(a.y, b.y), 0, v.h) - y1 };
}

function level(points: Point[]): Point[] {
  const a = points[0], b = points[points.length - 1];
  if (points.length > 1 && Math.abs(b.y - a.y) < Math.abs(b.x - a.x) * 0.25) return [a, { x: b.x, y: a.y }];
  return points;
}

/** Insert at the caret of whatever has the focus, so that the browser's own undo and input events apply. */
function insertText(text: string) { document.execCommand('insertText', false, text); }

function markSvg2(kind: 'check' | 'radio') {
  return kind === 'radio'
    ? s('svg', { viewBox: '0 0 1 1' }, s('circle', { cx: 0.5, cy: 0.5, r: 0.26, fill: 'currentColor' }))
    : s('svg', { viewBox: '0 0 1 1' }, s('path', { d: 'M.2 .54L.42 .76L.8 .24', fill: 'none', stroke: 'currentColor', 'stroke-width': 0.13, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
}
