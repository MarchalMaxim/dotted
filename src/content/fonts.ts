/** What is needed of a font to follow and list its text: code lengths, advances and Unicode. */
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFStream } from '@cantoo/pdf-lib';
import { CMap } from './cmap.ts';
import { ENCODINGS, standardFont, standardWidth, unicodeOfName, type Encoding } from './glyphnames.ts';
import { latin1 } from './tokens.ts';
import { get, getName, getNumber, getNumbers, streamBytes } from './objects.ts';

/** Measures are in text space, so for size 1. */
export interface Char {
  text: string;
  /** Horizontal width of the glyph. */
  width: number;
  /** Distance to the next glyph: along x, or along y (so usually negative) in vertical writing. */
  advance: number;
  /** Vertical writing only: how far left of the text position the glyph begins. */
  left: number;
  /** Size of the em square: 1, but for some Type 3 fonts. */
  em: number;
}

export interface PdfFont {
  vertical: boolean;
  /** Type 3: either way up in text space, for the text matrix to set right. */
  eitherWayUp: boolean;
  /** Its glyphs may show text of another font. */
  nested: boolean;
  /** Bytes taken by the code at `i`; 0 if that cannot be told. */
  codeLength(bytes: Uint8Array, i: number): number;
  /** Undefined if the width is not known for certain. */
  char(code: number): Char | undefined;
}

/** Undefined for a font that cannot be followed reliably. */
export function loadFont(dict: PDFDict): PdfFont | undefined {
  const type = getName(dict, 'Subtype');
  const load = type === 'Type0' ? composite : type === 'Type3' ? type3
    : type === 'Type1' || type === 'MMType1' || type === 'TrueType' ? simple : undefined;
  const font = load?.(dict);
  if (!font) return undefined;
  const cache = new Map<number, Char | undefined>();
  return {
    ...font,
    char(code) {
      if (!cache.has(code)) cache.set(code, font.char(code));
      return cache.get(code);
    },
  };
}

function toUnicode(dict: PDFDict): (code: number) => string {
  const name = getName(dict, 'ToUnicode');
  if (name?.startsWith('Identity')) return code => String.fromCharCode(code);
  const stream = get(dict, 'ToUnicode', PDFStream);
  if (!stream) return () => '';
  try {
    const map = CMap.parse(streamBytes(stream));
    return code => {
      const text = map.lookup(code);
      return typeof text === 'string' ? text.replaceAll('\0', '') : '';
    };
  } catch {
    return () => '';
  }
}

/** Glyph name for each code of a simple font, '' where only the font program knows. */
function encodingOf(dict: PDFDict, fallback: Encoding | undefined): Encoding {
  const encoding = get(dict, 'Encoding', PDFDict);
  const base = ENCODINGS[getName(dict, 'Encoding') ?? getName(encoding, 'BaseEncoding') ?? ''] ?? fallback ?? (() => '');
  const differences = get(encoding, 'Differences', PDFArray);
  if (!differences) return base;
  const names = new Map<number, string>();
  for (let i = 0, code = 0; i < differences.size(); i++) {
    const item = differences.lookup(i);
    if (item instanceof PDFNumber) code = item.asNumber();
    else if (item instanceof PDFName) names.set(code++, item.decodeText());
  }
  return code => names.get(code) ?? base(code);
}

/** The encoding inside an embedded Type 1 font, as older LaTeX files rely on. Its first part is plain PostScript. */
function type1Encoding(dict: PDFDict): Encoding | undefined {
  const file = get(get(dict, 'FontDescriptor', PDFDict), 'FontFile', PDFStream);
  if (!file) return undefined;
  let names: Map<number, string> | undefined;
  return code => {
    if (!names) {
      names = new Map();
      try {
        const program = latin1(streamBytes(file).subarray(0, 20000));
        for (const m of program.split('eexec')[0]!.matchAll(/dup\s+(\d+)\s*\/(\S+)\s+put/g)) names.set(+m[1]!, m[2]!);
      } catch { /* the text stays unknown */ }
    }
    return names.get(code) ?? '';
  };
}

function widthTable(dict: PDFDict): ((code: number) => number | undefined) | undefined {
  const widths = get(dict, 'Widths', PDFArray);
  if (!widths) return undefined;
  const first = getNumber(dict, 'FirstChar') ?? 0;
  const missing = getNumber(get(dict, 'FontDescriptor', PDFDict), 'MissingWidth') ?? 0;
  return code => (code >= first ? getNumber(widths, code - first) : undefined) ?? missing;
}

const oneByte = { vertical: false, eitherWayUp: false, nested: false, codeLength: () => 1 };
const horizontal = (text: string, width: number): Char =>
  ({ text, width, advance: width, left: 0, em: 1 });

function simple(dict: PDFDict): PdfFont {
  const standard = standardFont(getName(dict, 'BaseFont') ?? '');
  const symbolic = standard === 'Symbol' || standard === 'ZapfDingbats';
  const flags = getNumber(get(dict, 'FontDescriptor', PDFDict), 'Flags') ?? 0;
  const known = symbolic ? ENCODINGS[standard]
    : standard || !(flags & 4) ? ENCODINGS.StandardEncoding : type1Encoding(dict);
  const glyphName = encodingOf(dict, known);
  const unicode = toUnicode(dict), widths = widthTable(dict);
  return {
    ...oneByte,
    char(code) {
      const name = glyphName(code);
      // In a standard font a code without a glyph takes no room, but readers differ if it has a name, like .notdef.
      const width = widths ? widths(code) : standard && (name ? standardWidth(standard, name) : 0);
      return width === undefined ? undefined : horizontal(unicode(code) || unicodeOfName(name), width / 1000);
    },
  };
}

function type3(dict: PDFDict): PdfFont | undefined {
  const matrix = getNumbers(dict, 'FontMatrix'), widths = widthTable(dict), procs = get(dict, 'CharProcs', PDFDict);
  // A slanted or turned glyph space would make text advance sideways, which readers do not agree on.
  if (matrix?.length !== 6 || matrix[1] || matrix[2] || !matrix[0] || !widths || !procs) return undefined;
  const glyphName = encodingOf(dict, undefined), unicode = toUnicode(dict);
  // Bitmap fonts often have size 1 and glyphs as big as their pixels. Letters are about half an em wide.
  const all = getNumbers(dict, 'Widths')?.filter(w => w > 0) ?? [];
  const mean = Math.abs(all.reduce((a, w) => a + w, 0) / (all.length || 1) * matrix[0]);
  const em = mean > 0.2 && mean < 1.5 ? 1 : mean * 2 || 1;
  return {
    ...oneByte,
    eitherWayUp: true,
    nested: !!get(get(dict, 'Resources', PDFDict), 'Font', PDFDict)?.keys().length,
    char(code) {
      const name = glyphName(code);
      return { ...horizontal(unicode(code) || unicodeOfName(name), widths(code)! * matrix[0]!), em };
    },
  };
}

function composite(dict: PDFDict): PdfFont | undefined {
  const cid = get(get(dict, 'DescendantFonts', PDFArray), 0, PDFDict);
  const cmap = loadCMap(dict, 'Encoding');
  if (!cid || !cmap) return undefined;
  const unicode = toUnicode(dict);

  const widths = cidMetrics(get(cid, 'W', PDFArray), 1);
  const defaultWidth = getNumber(cid, 'DW') ?? 1000;
  const verticals = cidMetrics(get(cid, 'W2', PDFArray), 3);
  const [defaultY = 880, defaultAdvance = -1000] = getNumbers(cid, 'DW2') ?? [];

  return {
    vertical: cmap.vertical,
    eitherWayUp: false,
    nested: false,
    codeLength: (bytes, i) => cmap.codeLength(bytes, i),
    char(code) {
      const id = cmap.lookup(code);
      if (typeof id !== 'number') return undefined;
      const width = (widths(id)?.[0] ?? defaultWidth) / 1000;
      const char = horizontal(unicode(code), width);
      if (!cmap.vertical) return char;
      const [advance, left] = verticals(id) ?? [defaultAdvance, width * 500, defaultY];
      return { ...char, advance: advance! / 1000, left: left! / 1000 };
    },
  };
}

function loadCMap(dict: PDFDict, key: string, depth = 0): CMap | undefined {
  const name = getName(dict, key);
  if (name) return name === 'Identity-H' || name === 'Identity-V' ? CMap.identity(name === 'Identity-V') : undefined;
  const stream = get(dict, key, PDFStream);
  if (!stream || depth > 5) return undefined;
  const hasBase = stream.dict.has(PDFName.of('UseCMap'));
  const base = hasBase ? loadCMap(stream.dict, 'UseCMap', depth + 1) : undefined;
  if (hasBase && !base) return undefined;
  try {
    const map = CMap.parse(streamBytes(stream), base);
    if (getNumber(stream.dict, 'WMode') === 1) map.vertical = true;
    return map.missingBase || map.broken || !map.codespaces.length ? undefined : map;
  } catch {
    return undefined;
  }
}

/** Reads /W (one number per glyph) or /W2 (three): `first [a b c …]` or `first last a`. */
function cidMetrics(array: PDFArray | undefined, size: number): (cid: number) => number[] | undefined {
  const single = new Map<number, number[]>(), ranges: { lo: number; hi: number; value: number[] }[] = [];
  for (let i = 0; array && i + 1 < array.size();) {
    const lo = getNumber(array, i) ?? 0, list = getNumbers(array, i + 1);
    if (list) {
      for (let k = 0; (k + 1) * size <= list.length; k++) single.set(lo + k, list.slice(k * size, (k + 1) * size));
      i += 2;
    } else {
      const value = Array.from({ length: size }, (_, k) => getNumber(array, i + 2 + k) ?? 0);
      ranges.push({ lo, hi: getNumber(array, i + 1) ?? lo, value });
      i += 2 + size;
    }
  }
  return cid => single.get(cid) ?? ranges.find(r => cid >= r.lo && cid <= r.hi)?.value;
}
