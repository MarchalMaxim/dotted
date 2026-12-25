import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { FieldValue, FontFamily } from '../model.ts';
import { compose, mapRect } from '../geometry.ts';
import type { Anchor } from '../reword.ts';
import type { Matrix, Rect, Rot, TextBox } from '../types.ts';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
const DATA = new URL('pdfjs/', document.baseURI).href;

/** Hands pdf.js the data it asks for. The 168 small character maps travel as one file. */
class DataFactory {
  static #maps: Promise<Record<string, string>> | undefined;
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    if (kind === 'cMapUrl') {
      const maps = await (DataFactory.#maps ??= fetch(DATA + 'cmaps.json').then(r => r.json()));
      const b = atob(maps[filename.replace('.bcmap', '')]);
      return Uint8Array.from(b, c => c.charCodeAt(0));
    }
    const res = await fetch(DATA + (kind === 'wasmUrl' ? 'wasm/' : 'standard_fonts/') + filename);
    if (!res.ok) throw new Error('Missing ' + filename);
    return new Uint8Array(await res.arrayBuffer());
  }
}

/** A run of printed text on one line, as the reader would tap it. */
export interface PrintedLine extends TextBox {
  font: FontFamily;
  bold: boolean;
  italic: boolean;
  /** Characters whose position is known exactly. */
  anchors: Anchor[];
}
export interface Choice { label: string; value: string }
/** A real form field's box on the page. */
export interface Widget {
  id: string;
  name: string;
  label: string;
  rect: Rect;
  kind: 'text' | 'check' | 'radio' | 'choice' | 'sign';
  value: FieldValue;
  readOnly: boolean;
  /** check and radio: the value that means "on" for this box. */
  on?: string;
  options?: Choice[];
  multiple?: boolean;
  multiline?: boolean;
  maxLength?: number;
  comb?: boolean;
  align?: 'left' | 'center' | 'right';
  /** 0 means choose a size that fits. */
  size: number;
  /** The box is part of the field, not of the page, so we draw it. */
  border?: string;
  borderWidth?: number;
  background?: string;
}

export class WrongPassword extends Error {}

export class Source {
  #pages = new Map<number, Promise<PDFPageProxy>>();
  #lines = new Map<string, Promise<PrintedLine[]>>();
  private constructor(readonly pdf: PDFDocumentProxy, readonly sizes: readonly PageSize[], readonly password: string) {}

  static async open(bytes: Uint8Array, password = ''): Promise<Source> {
    const task = pdfjs.getDocument({
      data: bytes.slice(), // pdf.js takes ownership of the buffer
      password,
      wasmUrl: DATA + 'wasm/', // also where the worker looks for the decoders that do without wasm
      useWorkerFetch: false,
      BinaryDataFactory: DataFactory,
      verbosity: 0,
    });
    try {
      const pdf = await task.promise;
      const first = await pdf.getPage(1);
      const size = measure(first);
      const src = new Source(pdf, [size, ...Array.from({ length: pdf.numPages - 1 }, () => size)], password);
      src.#pages.set(0, Promise.resolve(first));
      return src;
    } catch (e) {
      void task.destroy();
      if ((e as Error).name === 'PasswordException') throw new WrongPassword();
      throw e;
    }
  }

  page(i: number): Promise<PDFPageProxy> {
    let p = this.#pages.get(i);
    if (!p) this.#pages.set(i, (p = this.pdf.getPage(i + 1)));
    return p;
  }

  /** Learn the real size of every page; until then they are assumed to match the first. */
  async measureAll(changed: () => void) {
    const sizes = this.sizes as PageSize[];
    let dirty = false;
    for (let i = 1; i < this.pdf.numPages; i++) {
      const s = measure(await this.page(i));
      if (s.w !== sizes[i].w || s.h !== sizes[i].h) dirty = true;
      sizes[i] = s;
      if (i % 40 === 0 && dirty) { changed(); dirty = false; }
    }
    if (dirty) changed();
  }

  /** Displayed page size in points after the reader's own turn. */
  size(i: number, turn: Rot): { w: number; h: number } {
    const { w, h } = this.sizes[i];
    return turn % 180 ? { w: h, h: w } : { w, h };
  }

  async toView(i: number, turn: Rot): Promise<Matrix> {
    const p = await this.page(i);
    return p.getViewport({ scale: 1, rotation: (p.rotate + turn) % 360 }).transform as Matrix;
  }

  /**
   * Draw a page, or the part of it inside `clip` (view space), at `scale`
   * pixels per point. Returns a handle so that stale work can be dropped.
   */
  render(i: number, turn: Rot, canvas: HTMLCanvasElement, scale: number, opts: { clip?: Rect; bare?: boolean } = {}) {
    let task: { cancel(): void; promise: Promise<void> } | undefined;
    let cancelled = false;
    const done = (async () => {
      const p = await this.page(i);
      if (cancelled) return false;
      const { w, h } = this.size(i, turn);
      const clip = opts.clip ?? { x: 0, y: 0, w, h };
      canvas.width = Math.max(1, Math.round(clip.w * scale));
      canvas.height = Math.max(1, Math.round(clip.h * scale));
      const viewport = p.getViewport({ scale, rotation: (p.rotate + turn) % 360, offsetX: -clip.x * scale, offsetY: -clip.y * scale });
      if (opts.bare) (p as WithImages).imageCoordinates = null; // else it keeps those of an earlier turn
      task = p.render({
        canvas, viewport,
        annotationMode: opts.bare ? pdfjs.AnnotationMode.DISABLE : pdfjs.AnnotationMode.ENABLE_FORMS,
        recordImages: !!opts.bare,
      });
      try { await task.promise; return true; } catch (e) {
        if ((e as Error).name === 'RenderingCancelledException') return false;
        throw e;
      }
    })();
    return { done, cancel() { cancelled = true; task?.cancel(); } };
  }

  /** Where the pictures on a page are. Known once the page has been rendered `bare` at this turn. */
  async pictures(i: number, turn: Rot): Promise<Rect[]> {
    const c = ((await this.page(i)) as WithImages).imageCoordinates ?? [];
    const { w, h } = this.size(i, turn);
    const out: Rect[] = [];
    for (let k = 0; k + 5 < c.length; k += 6) {
      // Three corners, as fractions of the page; the fourth follows from them.
      const xs = [c[k], c[k + 2], c[k + 4], c[k + 2] + c[k + 4] - c[k]], ys = [c[k + 1], c[k + 3], c[k + 5], c[k + 3] + c[k + 5] - c[k + 1]];
      const x = Math.max(0, Math.min(...xs)) * w, y = Math.max(0, Math.min(...ys)) * h;
      const r = { x, y, w: Math.min(1, Math.max(...xs)) * w - x, h: Math.min(1, Math.max(...ys)) * h - y };
      if (r.w >= 14 && r.h >= 14) out.push(r);
    }
    return out;
  }

  /** Printed text, joined into lines. */
  lines(i: number, turn: Rot): Promise<PrintedLine[]> {
    const key = `${i}/${turn}`;
    let r = this.#lines.get(key);
    if (!r) this.#lines.set(key, (r = this.#readLines(i, turn).catch(() => [])));
    return r;
  }

  async #readLines(i: number, turn: Rot): Promise<PrintedLine[]> {
    const p = await this.page(i);
    const [content, view] = await Promise.all([p.getTextContent(), this.toView(i, turn)]);
    const out: (PrintedLine & { fontName: string; base: number })[] = [];
    for (const it of content.items) {
      if (!('str' in it) || !it.str) continue;
      const m = compose(it.transform as Matrix, view);
      const size = Math.hypot(m[2], m[3]);
      // Only upright text can be edited in place.
      if (!size || Math.abs(m[1]) > 0.02 * size || m[0] <= 0) continue;
      const x = m[4], base = m[5], w = it.width;
      // pdf.js fills the distance between two columns with a wide space; they are not one line.
      if (!it.str.trim() && w > size * 1.1) continue;
      const last = out[out.length - 1];
      const gap = last ? x - (last.x + last.w) : 0;
      if (last && Math.abs(last.base - base) < size * 0.15 && Math.abs(last.size - size) < 0.6 && gap > -size * 0.3 && gap < size * 1.1) {
        // Same line: carry on, adding the space that a jump in position stands for.
        if (gap > size * 0.18 && !last.str.endsWith(' ') && !it.str.startsWith(' ')) last.str += ' ';
        last.anchors.push({ i: last.str.length, x });
        last.str += it.str;
        last.w = Math.max(last.w, x + w - last.x);
        last.anchors.push({ i: last.str.length, x: x + w });
      } else if (it.str.trim()) {
        const style = fontStyle(p, it.fontName, content.styles[it.fontName]?.fontFamily ?? '');
        out.push({ str: it.str, x, y: base - size * 0.8, w, h: size, size, base, fontName: it.fontName, ...style, anchors: [{ i: 0, x }, { i: it.str.length, x: x + w }] });
      }
    }
    return out.map(({ base: _b, fontName: _f, ...l }) => ({ ...l, str: l.str.trimEnd() }))
      .filter(l => l.w > 0 && !/^[_.\s…-]+$/.test(l.str) || l.str.length < 3);
  }

  /** The page's real form fields. */
  async widgets(i: number, turn: Rot): Promise<Widget[]> {
    const p = await this.page(i);
    const [list, view] = await Promise.all([p.getAnnotations({ intent: 'display' }), this.toView(i, turn)]);
    const out: Widget[] = [];
    for (const a of list) {
      if (a.subtype !== 'Widget' || a.hidden || a.noView || !a.fieldName) continue;
      const [x1, y1, x2, y2] = a.rect as number[];
      const base = {
        id: a.id as string, name: a.fieldName as string, label: (a.alternativeText || a.fieldName) as string,
        rect: mapRect(view, { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }),
        readOnly: !!a.readOnly, size: (a.defaultAppearanceData?.fontSize as number) || 0,
        border: cssColor(a.borderColor), borderWidth: (a.borderStyle?.width as number) ?? 1, background: cssColor(a.backgroundColor),
        align: (['left', 'center', 'right'] as const)[a.textAlignment as number] ?? 'left',
      };
      if (a.fieldType === 'Tx') {
        out.push({ ...base, kind: 'text', value: textOf(a.fieldValue), multiline: a.multiLine, maxLength: a.maxLen || undefined, comb: a.comb });
      } else if (a.fieldType === 'Btn' && a.checkBox) {
        out.push({ ...base, kind: 'check', on: a.exportValue, value: a.fieldValue === 'Off' ? '' : textOf(a.fieldValue) });
      } else if (a.fieldType === 'Btn' && a.radioButton) {
        out.push({ ...base, kind: 'radio', on: a.buttonValue, value: a.fieldValue === 'Off' ? '' : textOf(a.fieldValue) });
      } else if (a.fieldType === 'Ch') {
        const values: string[] = Array.isArray(a.fieldValue) ? a.fieldValue : [textOf(a.fieldValue)];
        out.push({
          ...base, kind: 'choice', multiple: a.multiSelect, value: a.multiSelect ? values.filter(Boolean) : values[0] ?? '',
          options: (a.options ?? []).map((o: { displayValue: string; exportValue: string }) => ({ label: o.displayValue, value: o.exportValue })),
        });
      } else if (a.fieldType === 'Sig') {
        out.push({ ...base, kind: 'sign', value: a.fieldValue ? 'signed' : '' });
      }
    }
    return out;
  }

  /** Does the file bring real form fields, and has it been signed digitally? */
  async formInfo(): Promise<{ fields: boolean; signed: boolean }> {
    try {
      const found = (await this.pdf.getFieldObjects()) as unknown;
      const lists = found instanceof Map ? [...found.values()] : Object.values(found ?? {});
      const all = lists.flat() as { type?: string; value?: unknown }[];
      return { fields: all.length > 0, signed: all.some(f => f.type === 'signature' && !!f.value) };
    } catch { return { fields: false, signed: false }; }
  }

  close() { void this.pdf.loadingTask.destroy(); }
}

type WithImages = PDFPageProxy & { imageCoordinates: ArrayLike<number> | null };
interface PageSize { w: number; h: number }
function measure(p: PDFPageProxy): PageSize {
  const v = p.getViewport({ scale: 1 });
  return { w: v.width, h: v.height };
}
const cssColor = (c: ArrayLike<number> | null | undefined) => (c && c.length === 3 ? `rgb(${c[0]},${c[1]},${c[2]})` : undefined);
const textOf = (v: unknown) => (v == null ? '' : Array.isArray(v) ? String(v[0] ?? '') : String(v));

/** Which of our three families stands in best for a printed font. */
function fontStyle(p: PDFPageProxy, id: string, css: string): Pick<PrintedLine, 'font' | 'bold' | 'italic'> {
  let name = '', f: { name?: string; bold?: boolean; black?: boolean; italic?: boolean; isMonospace?: boolean; isSerifFont?: boolean } = {};
  try { if (p.commonObjs.has(id)) { f = p.commonObjs.get(id); name = f.name ?? ''; } } catch { /* not loaded yet: the CSS family will do */ }
  const mono = f.isMonospace || /mono|courier|consol/i.test(name + css);
  const sans = /sans|arial|helvet|calibri|verdana|tahoma|roboto|inter|gothic|segoe|frutiger|univers|myriad/i.test(name);
  const serif = !sans && (/times|serif|roman|georgia|garamond|cambria|minion|book|palatino|cmr|nimbusrom/i.test(name) || (/(^|[^-])serif/.test(css) && !/sans-serif/.test(css)));
  return {
    font: mono ? 'mono' : serif ? 'serif' : 'sans',
    bold: !!(f.bold || f.black) || /bold|black|heavy|semibold|demi/i.test(name),
    italic: !!f.italic || /ital|obliq/i.test(name),
  };
}
