/**
 * Walks a content stream the way a viewer does, following every glyph or every
 * image, and notes what would have to change in the stream to take some of them
 * out. Nothing is modified here; see commit.ts.
 */
import { PDFArray, PDFDict, PDFName, PDFStream } from '@cantoo/pdf-lib';
import { compose, mapRect } from '../geometry.ts';
import type { Matrix, Point, Rect } from '../types.ts';
import { loadFont, type Char, type PdfFont } from './fonts.ts';
import type { Glyph, PlacedImage } from './index.ts';
import { get, getName, getNumber, getNumbers, streamBytes } from './objects.ts';
import { forEachOp, latin1, type Token } from './tokens.ts';

/** Shared by a page and all the forms on it. */
export interface Walk {
  /** What to follow. Text that cannot be followed is no obstacle to finding images, and the other way round. */
  seek: 'text' | 'images';
  glyphs: Glyph[];
  images: PlacedImage[];
  /** Whether to take out a glyph, given its centre, or an image, given its box. */
  hitGlyph: (center: Point) => boolean;
  hitImage: (rect: Rect) => boolean;
  fonts: Map<PDFDict, PdfFont | undefined>;
  /** Decoded forms. */
  contents: Map<PDFStream, Uint8Array>;
  /** Forms being drawn, to stop one that draws itself. */
  open: PDFStream[];
  /** Forms that do. A changed copy would draw the original as well, so leave them alone. */
  looping: Set<PDFStream>;
  /** Bytes of forms that may still be read, so that nested repetition cannot take forever. */
  budget: number;
}

export interface Edit { s: number; e: number; text: string }

/** What was found in one stream, drawn at one place. */
export interface Plan {
  bytes: Uint8Array;
  resources: PDFDict | undefined;
  /** Everything in it was understood, forms included. */
  complete: boolean;
  /** This stream itself was understood, so it is safe to edit. */
  editable: boolean;
  edits: Edit[];
  /** Glyphs or images that `edits` take out. */
  removed: number;
  /** Names of resources to be swapped for a changed copy. */
  forms: { name: Token; stream: PDFStream; plan: Plan }[];
  properties: { name: Token; dict: PDFDict }[];
  /** `category/name` of resources that an edit takes out of use, and of those still used as they are. */
  dropped: Set<string>;
  kept: Set<string>;
  /** Something not followed may use this stream's resources, so `kept` may not be all. */
  lent: boolean;
}

export interface State {
  ctm: Matrix;
  font: PdfFont | undefined;
  size: number;
  charSpace: number;
  wordSpace: number;
  scale: number;
  leading: number;
  rise: number;
  mode: number;
}

export const initialState = (): State => ({
  ctm: [1, 0, 0, 1, 0, 0], font: undefined, size: 0, charSpace: 0, wordSpace: 0, scale: 1, leading: 0, rise: 0, mode: 0,
});

/** A marked-content sequence. */
interface Marked {
  /** Plans to take out its /ActualText; gone once that is done. */
  drop?: () => void;
  /** The resource that holds the /ActualText, if it is not written in place. */
  key?: string;
}

export const removals = (plan: Plan): number =>
  plan.editable ? plan.forms.reduce((n, f) => n + removals(f.plan), plan.removed) : 0;

/** `joins`: where in `bytes` separate streams were put together. */
export function interpret(
  walk: Walk, bytes: Uint8Array, resources: PDFDict | undefined, inherited: State, joins?: number[],
): Plan {
  const plan: Plan = {
    bytes, resources, complete: true, editable: true, edits: [], removed: 0, forms: [], properties: [],
    dropped: new Set(), kept: new Set(), lent: false,
  };
  let state = { ...inherited };
  const stack: State[] = [];
  const marked: Marked[] = [];
  let textMatrix: Matrix = [1, 0, 0, 1, 0, 0], lineMatrix = textMatrix;
  let inText = false;
  /** Readers disagree on where text goes after Q inside BT … ET, until the next Tm. */
  let lost = false;

  const doubt = () => { plan.complete = plan.editable = false; };
  const resource = (category: string, name: string) => get(get(resources, category, PDFDict), name, PDFDict);

  const setFont = (dict: PDFDict | undefined) => {
    if (dict && !walk.fonts.has(dict)) walk.fonts.set(dict, loadFont(dict));
    state.font = dict && walk.fonts.get(dict);
    // The drawings that are its glyphs then rely on the resources of the page.
    if (getName(dict, 'Subtype') === 'Type3' && !dict!.has(PDFName.Resources)) plan.lent = true;
  };
  const moveLine = (x: number, y: number) => { textMatrix = lineMatrix = compose([1, 0, 0, 1, x, y], lineMatrix); };

  /** Moves the text position by an amount in text space, already scaled. */
  const advance = (by: number) => {
    textMatrix = compose(state.font?.vertical ? [1, 0, 0, 1, 0, by] : [1, 0, 0, 1, by, 0], textMatrix);
  };

  /** Shows a string; returns for each removed glyph its place in the string and what to move instead. */
  const showString = (string: Uint8Array): { i: number; n: number; gap: number }[] => {
    const { font, size, scale } = state, cut: { i: number; n: number; gap: number }[] = [];
    if (string.length && (!font || !inText || lost)) { doubt(); return cut; }
    if (font?.nested) plan.complete = false;
    for (let i = 0; i < string.length;) {
      const n = font!.codeLength(string, i);
      let code = 0;
      for (let k = 0; k < n; k++) code = code * 256 + string[i + k]!;
      const char = n ? font!.char(code) : undefined;
      if (!char) { doubt(); return cut; }
      const matrix = compose(compose([size * scale, 0, 0, size, 0, state.rise], textMatrix), state.ctm);
      const glyph = place(char, matrix, font!, state.mode);
      walk.glyphs.push(glyph);
      // Word space applies to the single byte 32 only, never to a wider code of that value.
      const space = state.charSpace + (n === 1 && code === 32 ? state.wordSpace : 0);
      if (walk.hitGlyph(glyph.center)) {
        // Modes from 4 up also clip what follows, and size 0 leaves no way to write the gap.
        if (state.mode >= 4 || (size === 0 && space !== 0)) doubt();
        else cut.push({ i, n, gap: -1000 * (char.advance + (size ? space / size : 0)) });
      }
      advance((char.advance * size + space) * (font!.vertical ? 1 : scale));
      i += n;
    }
    return cut;
  };

  /** Shows the operand of Tj or TJ and plans the edit; `before` is what the operator does besides showing. */
  const show = (operand: Token, s: number, e: number, before = '') => {
    if (walk.seek !== 'text') return;
    const items = operand.t === 'arr' ? operand.v : [operand];
    let removed = 0;
    const out = new TextArray(bytes);
    for (const item of items) {
      if (item.t === 'num') {
        advance((-item.v / 1000) * state.size * (state.font?.vertical ? 1 : state.scale));
        out.move(item.v, item);
      } else if (item.t === 'str') {
        const cut = showString(item.v);
        removed += cut.length;
        if (!cut.length) out.keep(item);
        let from = 0;
        for (const { i, n, gap } of cut) {
          out.string(item.v.subarray(from, i));
          out.move(gap);
          from = i + n;
        }
        if (cut.length) out.string(item.v.subarray(from));
      } else return doubt();
    }
    if (!removed) return;
    plan.removed += removed;
    plan.edits.push({ s, e, text: before + out.write(state.charSpace) });
    dropActualText();
  };

  /** An image fills the unit square. `name` is missing for an inline one. */
  const drawImage = (s: number, e: number, name?: string) => {
    if (walk.seek !== 'images') return true;
    const rect = mapRect(state.ctm, { x: 0, y: 0, w: 1, h: 1 });
    walk.images.push({ rect });
    if (!walk.hitImage(rect)) return true;
    plan.removed++;
    plan.edits.push({ s, e, text: '' });
    if (name !== undefined) plan.dropped.add(`XObject/${name}`);
    dropActualText();
    return false;
  };

  const drawForm = (name: Token, stream: PDFStream) => {
    const own = get(stream.dict, 'Resources', PDFDict);
    const incomplete = () => { plan.complete = false; plan.lent ||= !own; };
    if (walk.open.includes(stream)) walk.open.slice(walk.open.indexOf(stream)).forEach(f => walk.looping.add(f));
    if (walk.looping.has(stream) || walk.open.length > 20 || walk.budget < 0) return incomplete();
    const matrix = getNumbers(stream.dict, 'Matrix');
    if (matrix && matrix.length !== 6) return incomplete();
    let content = walk.contents.get(stream);
    try { content ??= streamBytes(stream); } catch { return incomplete(); }
    walk.contents.set(stream, content);
    walk.budget -= content.length + 100;
    walk.open.push(stream);
    const inner = interpret(walk, content, own ?? resources, { ...state, ctm: matrix ? compose(matrix as Matrix, state.ctm) : state.ctm });
    walk.open.pop();
    if (!inner.complete) plan.complete = false;
    if (walk.looping.has(stream)) inner.editable = false;
    if (!own) {
      inner.kept.forEach(k => plan.kept.add(k));
      inner.dropped.forEach(k => plan.dropped.add(k));
      plan.lent ||= inner.lent || !inner.editable;
    }
    if (!removals(inner)) return void plan.kept.add(`XObject/${name.v}`);
    plan.forms.push({ name, stream, plan: inner });
    plan.dropped.add(`XObject/${name.v}`);
    dropActualText();
  };

  /** Patterns and soft masks are not followed; own up to it if they may hold what is sought. */
  const checkHidden = (stream: PDFStream | undefined) => {
    const category = walk.seek === 'text' ? 'Font' : 'XObject';
    if (get(get(stream?.dict, 'Resources', PDFDict), category, PDFDict)?.keys().length) plan.complete = false;
  };

  const beginMarked = (properties: Token): Marked => {
    if (properties.t === 'dict') {
      const entry = properties.v.find(d => d.key === 'ActualText');
      return entry ? { drop: () => plan.edits.push({ s: entry.s, e: entry.value.e, text: '' }) } : {};
    }
    if (properties.t !== 'name') return {};
    const dict = resource('Properties', properties.v), key = `Properties/${properties.v}`;
    if (!dict?.has(PDFName.of('ActualText'))) { plan.kept.add(key); return {}; }
    return { key, drop: () => { plan.properties.push({ name: properties, dict }); plan.dropped.add(key); } };
  };
  /** Copying text prefers /ActualText over the glyphs, so it would bring removed ones back. */
  const dropActualText = () => {
    for (const m of marked) { m.drop?.(); delete m.drop; }
  };
  const endMarked = (m: Marked | undefined) => {
    if (m?.drop && m.key) plan.kept.add(m.key);
  };

  const run = (op: string, args: Token[], s: number, e: number) => {
    const num = (i: number) => {
      const a = args[i]!;
      if (a.t !== 'num') throw new Error(`${op} needs a number`);
      return a.v;
    };
    const name = (i: number) => {
      const a = args[i]!;
      if (a.t !== 'name') throw new Error(`${op} needs a name`);
      return a.v;
    };
    const matrix = () => [0, 1, 2, 3, 4, 5].map(num) as Matrix;
    const raw = (i: number) => latin1(bytes, args[i]!.s, args[i]!.e);
    switch (op) {
      case 'q': stack.push({ ...state }); break;
      case 'Q':
        if (inText) lost = true;
        state = stack.pop() ?? state;
        break;
      case 'cm': state.ctm = compose(matrix(), state.ctm); break;
      case 'gs': {
        const gs = resource('ExtGState', name(0));
        const font = get(gs, 'Font', PDFArray);
        if (font) { setFont(get(font, 0, PDFDict)); state.size = getNumber(font, 1) ?? 0; }
        checkHidden(get(get(gs, 'SMask', PDFDict), 'G', PDFStream));
        break;
      }

      case 'BT': inText = true; lost = false; textMatrix = lineMatrix = [1, 0, 0, 1, 0, 0]; break;
      case 'ET': inText = false; break;
      case 'Tf': setFont(resource('Font', name(0))); state.size = num(1); break;
      case 'Tc': state.charSpace = num(0); break;
      case 'Tw': state.wordSpace = num(0); break;
      case 'Tz': state.scale = num(0) / 100; break;
      case 'TL': state.leading = num(0); break;
      case 'Ts': state.rise = num(0); break;
      case 'Tr': state.mode = num(0); break;
      case 'Td': moveLine(num(0), num(1)); break;
      case 'TD': state.leading = -num(1); moveLine(num(0), num(1)); break;
      case 'Tm': lost = false; textMatrix = lineMatrix = matrix(); break;
      case 'T*': moveLine(0, -state.leading); break;
      case 'Tj':
      case 'TJ': show(args[0]!, s, e); break;
      case "'": moveLine(0, -state.leading); show(args[0]!, s, e, 'T* '); break;
      case '"':
        state.wordSpace = num(0);
        state.charSpace = num(1);
        moveLine(0, -state.leading);
        show(args[2]!, s, e, `${raw(0)} Tw ${raw(1)} Tc T* `);
        break;

      case 'Do': {
        const stream = get(get(resources, 'XObject', PDFDict), name(0), PDFStream);
        const type = getName(stream?.dict, 'Subtype');
        if (type === 'Form') drawForm(args[0]!, stream!);
        else if (type !== 'Image' || drawImage(s, e, name(0))) plan.kept.add(`XObject/${name(0)}`);
        break;
      }
      case 'BI': drawImage(s, e); break;
      case 'scn':
      case 'SCN': {
        const last = args.at(-1);
        if (last?.t === 'name') checkHidden(get(get(resources, 'Pattern', PDFDict), last.v, PDFStream));
        break;
      }
      case 'BMC': marked.push({}); break;
      case 'BDC': marked.push(beginMarked(args[1]!)); break;
      case 'EMC': endMarked(marked.pop()); break;
    }
  };

  try {
    forEachOp(bytes, run, joins);
  } catch {
    doubt();
  }
  marked.forEach(endMarked);
  return plan;
}

function place(char: Char, matrix: Matrix, font: PdfFont, mode: number): Glyph {
  // Nobody means to write in mirror image, so that tells which way is up.
  const mirrored = matrix[0] * matrix[3] - matrix[1] * matrix[2] < 0;
  const em = font.eitherWayUp && mirrored ? -char.em : char.em;
  const box: Rect = font.vertical
    ? { x: -char.left, y: Math.min(0, char.advance), w: char.width, h: Math.abs(char.advance) }
    : { x: Math.min(0, char.width), y: Math.min(-0.2 * em, 0.8 * em), w: Math.abs(char.width), h: Math.abs(em) };
  const rect = mapRect(matrix, box);
  return {
    rect,
    // The matrix keeps middles in the middle: 0.3 em above the baseline, or half way down a vertical advance.
    center: { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 },
    text: char.text,
    size: Math.hypot(matrix[2], matrix[3]) * char.em,
    invisible: mode === 3,
  };
}

/** Collects the operand of a TJ, joining neighbouring moves. */
class TextArray {
  private readonly parts: string[] = [];
  /** A new move before the first string. */
  private lead = '';
  private readonly source: Uint8Array;
  private gap = 0;
  /** The original number, while the gap is nothing but that. */
  private gapToken: Token | undefined;
  private gapCount = 0;

  constructor(source: Uint8Array) { this.source = source; }

  move(by: number, token?: Token) {
    this.gap += by;
    this.gapToken = token;
    this.gapCount++;
  }

  /** A string that stays as it was. */
  keep(token: Token) { this.flush(); this.parts.push(latin1(this.source, token.s, token.e)); }

  string(codes: Uint8Array) {
    if (!codes.length) return;
    this.flush();
    this.parts.push(`<${Array.from(codes, c => c.toString(16).padStart(2, '0')).join('')}>`);
  }

  private flush() {
    const { gapToken: t } = this;
    if (!this.gapCount) return;
    const gap = this.gapCount === 1 && t ? latin1(this.source, t.s, t.e) : decimal(this.gap);
    if (!this.parts.length && !(this.gapCount === 1 && t)) this.lead = gap;
    else this.parts.push(gap);
    this.gap = this.gapCount = 0;
    this.gapToken = undefined;
  }

  /** The operators that show what was collected. */
  write(charSpace: number) {
    this.flush();
    const { lead, parts } = this;
    // In extracting text, pdf.js adds the character space to a move that follows no string. The app
    // relies on those positions, so have no character space there.
    if (!lead || !charSpace) return `[${lead ? `${lead} ` : ''}${parts.join(' ')}] TJ`;
    return `0 Tc [${lead}] TJ ${decimal(charSpace, 10)} Tc${parts.length ? ` [${parts.join(' ')}] TJ` : ''}`;
  }
}

/** PDF has no exponents. */
const decimal = (n: number, digits = 4) => n.toFixed(digits).replace(/\.?0+$/, '').replace(/^-0$/, '0');
