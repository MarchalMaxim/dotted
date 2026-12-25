import {
  PDFArray, PDFBool, PDFDict, PDFDocument, PDFName, PDFNumber, PDFHexString, PDFRef, PDFStream, StandardFonts,
  PDFCheckBox, PDFDropdown, PDFOptionList, PDFRadioGroup, PDFTextField, asPDFName,
  type PDFFont, type PDFObject, type PDFPage, type PDFForm,
} from '@cantoo/pdf-lib';
import { listGlyphs, listImages, removeGlyphs, removeImages } from '../content/index.ts';
import { compose, contains, invert, mapRect, overlap } from '../geometry.ts';
import {
  BASE, DOT_RADIUS, LINE, MARK_STROKES, MARK_WIDTH, bounds, itemMatrix, layoutLines, smooth,
  type DocState, type FontFamily, type Item, type TextItem,
} from '../model.ts';
import type { Matrix, Rect, Rot } from '../types.ts';

export interface ExportOptions {
  state: DocState;
  /** PDF space to view space for an original page at a given extra turn, as pdf.js computes it. */
  toView: (src: number, turn: Rot) => Matrix;
  /** Password the file was opened with. The saved copy keeps it. */
  password?: string;
  /** Make form fields part of the page so they can't be changed any more. */
  flatten?: boolean;
  /** Draws text that the standard PDF fonts can't encode. Returns a PNG covering the item's box. */
  rasterize: (it: TextItem) => Promise<Uint8Array>;
}
export interface ExportResult {
  bytes: Uint8Array<ArrayBuffer>;
  /** Things the reader should know about the saved copy. */
  notes: ExportNote[];
}
export type ExportNote = 'cover-only' | 'flatten-failed' | 'field-failed';

const n = (v: number) => {
  const s = v.toFixed(4).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
};
const cm = (m: Matrix) => m.map(n).join(' ');
const rgb = (hex: string) => [1, 3, 5].map(i => n(parseInt(hex.slice(i, i + 2), 16) / 255)).join(' ');

const FACES: Record<FontFamily, [StandardFonts, StandardFonts, StandardFonts, StandardFonts]> = {
  sans: [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique, StandardFonts.HelveticaBoldOblique],
  serif: [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold, StandardFonts.TimesRomanItalic, StandardFonts.TimesRomanBoldItalic],
  mono: [StandardFonts.Courier, StandardFonts.CourierBold, StandardFonts.CourierOblique, StandardFonts.CourierBoldOblique],
};

export async function exportPdf(original: Uint8Array, opt: ExportOptions): Promise<ExportResult> {
  const doc = await PDFDocument.load(original, { password: opt.password ?? '', updateMetadata: false, throwOnInvalidObject: false });
  const notes = new Set<ExportNote>();
  const originals = doc.getPages();

  // Fields first: flattening needs the widgets still on their pages.
  if (Object.keys(opt.state.fields).length || opt.flatten) await writeFields(doc, opt, notes);
  // Fonts used for that must be in the document before its text can be followed.
  await doc.flush();

  const fonts = new Map<string, PDFFont>();
  const fontFor = async (it: TextItem) => {
    const face = FACES[it.font][(it.bold ? 1 : 0) + (it.italic ? 2 : 0)];
    let f = fonts.get(face);
    if (!f) fonts.set(face, (f = await doc.embedFont(face)));
    return f;
  };

  for (const p of opt.state.pages) {
    const page = originals[p.src];
    if (!page) continue;
    const toView = opt.toView(p.src, p.turn);
    if (p.items.length) await drawItems(doc, page, p.items, invert(toView), { fontFor, rasterize: opt.rasterize, notes });
    if (p.turn) page.node.set(PDFName.of('Rotate'), PDFNumber.of((((page.getRotation().angle + p.turn) % 360) + 360) % 360));
  }

  arrangePages(doc, originals, opt.state.pages.map(p => p.src));
  await doc.flush();
  dropUnreachable(doc);

  if (opt.password) doc.encrypt({ userPassword: opt.password, ownerPassword: opt.password, permissions: { modifying: true, copying: true, annotating: true, fillingForms: true, printing: 'highResolution', documentAssembly: true, contentAccessibility: true } });
  const bytes = await doc.save({ updateFieldAppearances: false, addDefaultPage: false });
  return { bytes: bytes as Uint8Array<ArrayBuffer>, notes: [...notes] };
}

/* ---------- what the reader added ---------- */

interface DrawContext {
  fontFor(it: TextItem): Promise<PDFFont>;
  rasterize(it: TextItem): Promise<Uint8Array>;
  notes: Set<ExportNote>;
}

async function drawItems(doc: PDFDocument, page: PDFPage, items: readonly Item[], toPdf: Matrix, cx: DrawContext) {
  // Take erased and replaced words and pictures out of the page itself, so that they can't be selected, searched or copied.
  const user = (r: Rect) => mapRect(toPdf, r);
  const words = items.flatMap(it => (it.type === 'erase' && !it.picture ? [user(bounds(it))] : it.type === 'text' && it.replaces ? [user(it.replaces.area)] : []));
  /** Areas that need no cover, because what was there is gone. */
  const bare = new Set<Item>();
  /** Areas whose visible words were text, whatever picture lies behind them. */
  const written = new Set<Item>();
  if (words.length) {
    const { glyphs } = listGlyphs(doc, page);
    const { complete } = removeGlyphs(doc, page, words);
    if (!complete) cx.notes.add('cover-only');
    for (const it of items) {
      const area = it.type === 'erase' ? user(bounds(it)) : it.type === 'text' && it.replaces ? user(it.replaces.area) : null;
      const there = area && complete ? glyphs.filter(g => contains(area, g.center)) : [];
      // Invisible glyphs are the text layer of a scan, whose visible words are in a picture.
      if (!there.length || there.some(g => g.invisible)) continue;
      written.add(it);
      if (it.type === 'text') bare.add(it);
    }
  }
  for (const it of items) {
    if (it.type === 'erase' && !it.picture) { removeImages(doc, page, [{ rect: user(bounds(it)) }]); continue; }
    const area = it.type === 'erase' ? user(bounds(it)) : it.type === 'image' && it.replaces ? user(it.replaces.area) : null;
    if (!area) continue;
    // The screen only knows the visible part of a picture; find the whole one it belongs to.
    const fit = (r: Rect) => overlap(r, area) / (r.w * r.h + area.w * area.h - overlap(r, area));
    const best = listImages(doc, page).images.filter(i => overlap(i.rect, area) > 0.9 * area.w * area.h).sort((p, q) => fit(q.rect) - fit(p.rect))[0];
    if (best && removeImages(doc, page, [{ rect: best.rect, exact: true }]).removed) bare.add(it);
    else cx.notes.add('cover-only');
  }
  // Part of a picture, such as a word on a scan, can only be painted over.
  const covered = items.filter(it => !written.has(it) && ((it.type === 'erase' && !it.picture) || (it.type === 'text' && it.replaces)));
  if (covered.length) {
    const { images, complete } = listImages(doc, page);
    if (!complete || covered.some(it => images.some(i => overlap(i.rect, user(it.type === 'text' ? it.replaces!.area : bounds(it))) > 2))) cx.notes.add('cover-only');
  }

  const out: string[] = [];
  const image = async (bytes: Uint8Array, png: boolean) => {
    const img = png ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
    return page.node.newXObject('DottedImg', img.ref).asString();
  };
  let multiply = '';
  const cover = (r: { area: Rect; cover: string }) => {
    const a = user(r.area);
    out.push(`q ${rgb(r.cover)} rg ${n(a.x)} ${n(a.y)} ${n(a.w)} ${n(a.h)} re f Q`);
  };

  // Highlighter goes over everything else, as on screen.
  const glow = (it: Item) => (it.type === 'ink' && it.highlight ? 1 : 0);
  for (const it of [...items].sort((a, b) => glow(a) - glow(b))) {
    const m = compose(itemMatrix(it), toPdf);
    if (it.type === 'image' && it.replaces && !bare.has(it)) cover(it.replaces);
    if (it.type === 'erase') {
      if (!bare.has(it)) out.push(`q ${cm(m)} cm ${rgb(it.color)} rg 0 0 ${n(it.w)} ${n(it.h)} re f Q`);
    } else if (it.type === 'mark') {
      out.push(`q ${cm(m)} cm ${mark(it)} Q`);
    } else if (it.type === 'ink') {
      let gs = '';
      if (it.highlight) {
        multiply ||= page.node.newExtGState('DottedMul', doc.context.obj({ Type: 'ExtGState', BM: 'Multiply' }) as PDFDict).asString();
        gs = `${multiply} gs `;
      }
      const frame: Matrix = [it.w / it.vw, 0, 0, it.h / it.vh, 0, 0];
      const paths = it.strokes.map(s => path(smooth(s))).join(' ');
      out.push(`q ${gs}${cm(compose(frame, m))} cm 1 J 1 j ${n(it.width)} w ${rgb(it.color)} RG ${paths} S Q`);
    } else if (it.type === 'image') {
      const [head, data] = it.src.split(',');
      const key = await image(fromBase64(data), head.includes('png'));
      out.push(`q ${cm(compose([it.w, 0, 0, -it.h, 0, it.h], m))} cm ${key} Do Q`);
    } else {
      if (it.replaces && !bare.has(it)) cover(it.replaces);
      if (it.text.trim()) out.push(await text(it, m));
    }
  }

  async function text(it: TextItem, m: Matrix): Promise<string> {
    const font = await cx.fontFor(it);
    const can = new Set(font.getCharacterSet());
    if ([...it.text].some(c => c !== '\n' && !can.has(c.codePointAt(0)!))) {
      const key = await image(await cx.rasterize(it), true);
      return `q ${cm(compose([it.w, 0, 0, -it.h, 0, it.h], m))} cm ${key} Do Q`;
    }
    const lines = layoutLines(it, l => font.widthOfTextAtSize(l, 1));
    const key = page.node.newFontDictionary('Dotted', font.ref).asString();
    const show = (s: string, x: number, line: number) =>
      `${cm(compose([it.stretch ?? 1, 0, 0, -1, x, (BASE[it.font] + line * LINE) * it.size], m))} Tm ${font.encodeText(s).toString()} Tj`;
    const ops = it.cell
      ? [...it.text].map((c, i) => show(c, i * it.cell! + (it.cell! - font.widthOfTextAtSize(c, it.size)) / 2, 0))
      : lines.map((l, i) => (l.trim() ? show(l.trimEnd(), 0, i) : ''));
    return `BT ${key} ${n(it.size)} Tf ${rgb(it.color)} rg ${ops.filter(Boolean).join(' ')} ET`;
  }

  if (!out.length) return;
  // Close off whatever graphics state the page leaves open, then draw on top.
  const ctx = doc.context;
  page.node.normalize();
  page.node.wrapContentStreams(ctx.register(ctx.stream('q\n')), ctx.register(ctx.stream('\nQ\n')));
  page.node.addContentStream(ctx.register(ctx.flateStream(out.join('\n'))));
}

function path(segs: ReturnType<typeof smooth>): string {
  let x = 0, y = 0;
  return segs.map(s => {
    if (s[0] !== 'Q') { [, x, y] = s; return `${n(x)} ${n(y)} ${s[0] === 'M' ? 'm' : 'l'}`; }
    const [, qx, qy, ex, ey] = s;
    const c = [x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), ex + (2 / 3) * (qx - ex), ey + (2 / 3) * (qy - ey), ex, ey];
    [x, y] = [ex, ey];
    return `${c.map(n).join(' ')} c`;
  }).join(' ');
}

function mark(it: Extract<Item, { type: 'mark' }>): string {
  if (it.mark === 'dot') {
    const r = DOT_RADIUS, k = r * 0.5523, c = 0.5;
    const curve = (...v: number[]) => `${v.map((q, i) => n((c + q) * (i % 2 ? it.h : it.w))).join(' ')} c`;
    return `${rgb(it.color)} rg ${n((c + r) * it.w)} ${n(c * it.h)} m ${curve(r, k, k, r, 0, r)} ${curve(-k, r, -r, k, -r, 0)} ${curve(-r, -k, -k, -r, 0, -r)} ${curve(k, -r, r, -k, r, 0)} f`;
  }
  const segs = MARK_STROKES[it.mark].map(s => s.map((v, i) => n(v * (i % 2 ? it.h : it.w)))
    .reduce((acc, v, i) => acc + v + ' ' + (i % 2 ? (i === 1 ? 'm ' : 'l ') : ''), '')).join('');
  return `1 J 1 j ${n(MARK_WIDTH * Math.min(it.w, it.h))} w ${rgb(it.color)} RG ${segs}S`;
}

function fromBase64(s: string): Uint8Array {
  const b = atob(s), out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}

/* ---------- real form fields ---------- */

async function writeFields(doc: PDFDocument, opt: ExportOptions, notes: Set<ExportNote>) {
  let form: PDFForm;
  try { form = doc.getForm(); } catch { notes.add('field-failed'); return; }
  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const charset = new Set(helv.getCharacterSet());
  const needViewer = () => form.acroForm.dict.set(PDFName.of('NeedAppearances'), PDFBool.True);

  for (const [name, value] of Object.entries(opt.state.fields)) {
    try {
      const field = form.getFieldMaybe(name);
      if (!field) { notes.add('field-failed'); continue; }
      if (field instanceof PDFCheckBox || field instanceof PDFRadioGroup) {
        setButton(field.acroField.dict, field.acroField.getWidgets().map(w => w.dict), String(value || ''));
      } else if (field instanceof PDFTextField) {
        const text = String(value);
        if ([...text].every(c => c === '\n' || charset.has(c.codePointAt(0)!))) {
          if (field.isRichFormatted()) field.disableRichFormatting();
          const max = field.getMaxLength();
          field.setText(max === undefined ? text : text.slice(0, max));
          field.updateAppearances(helv);
        } else {
          // Outside the standard fonts: store the value and let the viewer draw it.
          field.acroField.dict.set(PDFName.of('V'), utf16(text));
          for (const w of field.acroField.getWidgets()) w.dict.delete(PDFName.of('AP'));
          needViewer();
        }
      } else if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
        const picked = (Array.isArray(value) ? value : [String(value)]).filter(Boolean);
        field.acroField.dict.set(PDFName.of('V'), picked.length === 1 ? utf16(picked[0]) : doc.context.obj(picked.map(utf16)));
        field.acroField.dict.delete(PDFName.of('I'));
        try { field.updateAppearances(helv); } catch { needViewer(); }
      }
    } catch { notes.add('field-failed'); }
  }
  if (opt.flatten) {
    try { form.flatten({ updateFieldAppearances: false } as never); } catch { notes.add('flatten-failed'); }
  }
}

const utf16 = (s: string) => PDFHexString.fromText(s);

/** Tick the widgets whose own "on" name matches, and untick the rest. */
function setButton(field: PDFDict, widgets: PDFDict[], on: string) {
  const name = on ? asPDFName(on) : PDFName.of('Off');
  field.set(PDFName.of('V'), name);
  for (const w of widgets) {
    const normal = w.lookupMaybe(PDFName.of('AP'), PDFDict)?.lookup(PDFName.of('N'));
    const has = on !== '' && normal instanceof PDFDict && normal.keys().some(k => k.decodeText() === on);
    w.set(PDFName.of('AS'), has ? name : PDFName.of('Off'));
  }
}

/* ---------- pages ---------- */

function arrangePages(doc: PDFDocument, originals: PDFPage[], order: number[]) {
  if (order.length === originals.length && order.every((s, i) => s === i)) return;
  // Pages are about to change parents, so pin down what they inherit.
  for (const page of originals) {
    for (const key of ['Resources', 'MediaBox', 'CropBox', 'Rotate'].map(k => PDFName.of(k))) {
      const v = page.node.get(key) ?? page.node.getInheritableAttribute(key);
      if (v) page.node.set(key, v);
    }
  }
  const kept = new Set(order);
  for (let i = originals.length - 1; i >= 0; i--) doc.removePage(i);
  for (const src of order) {
    doc.addPage(originals[src]);
    // Removing a page also drops its object, so put that back.
    doc.context.assign(originals[src].ref, originals[src].node);
  }
  // Bookmarks may still point at a deleted page. Without its object, nothing of it is left in the file.
  originals.forEach((p, i) => { if (!kept.has(i)) doc.context.delete(p.ref); });
}

/**
 * Forget objects nothing refers to any more. Without this, the old versions of
 * edited streams and the contents of deleted pages would still be in the file.
 */
function dropUnreachable(doc: PDFDocument) {
  const ctx = doc.context;
  const seen = new Set<PDFRef>();
  const stack: (PDFObject | undefined)[] = [ctx.trailerInfo.Root, ctx.trailerInfo.Info, ctx.trailerInfo.ID];
  while (stack.length) {
    const o = stack.pop();
    if (o instanceof PDFRef) {
      if (!seen.has(o)) { seen.add(o); stack.push(ctx.lookup(o)); }
    } else if (o instanceof PDFArray) stack.push(...o.asArray());
    else if (o instanceof PDFDict) stack.push(...o.values());
    else if (o instanceof PDFStream) stack.push(...o.dict.values());
  }
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!seen.has(ref)) ctx.delete(ref);
}
