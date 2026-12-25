/**
 * A tolerant tokenizer for PDF content streams (and CMaps, which use the same
 * syntax). Every token knows its byte range, so an editor can splice a stream
 * and leave everything else byte for byte as it was.
 */
export type Token = { s: number; e: number } & (
  | { t: 'num'; v: number }
  | { t: 'name'; v: string }
  | { t: 'str'; v: Uint8Array }
  | { t: 'arr'; v: Token[] }
  | { t: 'dict'; v: DictEntry[] }
  | { t: 'const'; v: string } // true, false, null
  | { t: 'op'; v: string }
);
export interface DictEntry { key: string; s: number; value: Token }

// Character classes: 1 = whitespace, 2 = delimiter, 0 = regular.
const CLASS = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) CLASS[c] = 1;
for (const c of '()<>[]{}/%') CLASS[c.charCodeAt(0)] = 2;
export const isWhite = (c: number) => CLASS[c] === 1;
/** False past the end of the data, where `c` is undefined. */
export const isRegular = (c: number) => CLASS[c] === 0;

const hexValue = (c: number) =>
  c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1;

const ESCAPES: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12 };

export class Lexer {
  readonly bytes: Uint8Array;
  pos: number;
  private readonly joins: number[];
  private depth = 0;

  /** `joins` are the places where separate streams were put together. */
  constructor(bytes: Uint8Array, pos = 0, joins: number[] = []) {
    this.bytes = bytes;
    this.pos = pos;
    this.joins = joins;
  }

  /** Readers disagree on what lies between two streams, which matters if it is inside a string or image. */
  checkJoins(s: number, e: number) {
    if (this.joins.some(j => s < j && j < e)) throw new Error(`data split across streams at ${s}`);
  }

  /** The next token, or undefined at the end. Throws if the data makes no sense. */
  next(): Token | undefined {
    this.skipSpace();
    const b = this.bytes, s = this.pos;
    if (s >= b.length) return undefined;
    const c = b[s]!;
    if ((c >= 48 && c <= 57) || c === 45 || c === 46 || c === 43) return this.number(s);
    switch (c) {
      case 47: return this.name(s);
      case 40: return this.literal(s);
      case 60: return b[s + 1] === 60 ? this.dict(s) : this.hex(s);
      case 91: return this.array(s);
    }
    let e = s + 1;
    // Braces only occur in PostScript, so in CMaps; there they are tokens by themselves.
    if (c !== 123 && c !== 125) {
      if (CLASS[c] === 2) throw new Error(`stray delimiter at ${s}`);
      while (isRegular(b[e]!)) e++;
    }
    this.pos = e;
    const v = latin1(b, s, e);
    return { t: v === 'true' || v === 'false' || v === 'null' ? 'const' : 'op', v, s, e };
  }

  private skipSpace() {
    const b = this.bytes;
    for (; ;) {
      while (isWhite(b[this.pos]!)) this.pos++;
      if (b[this.pos] !== 37 /* % */) return;
      while (this.pos < b.length && b[this.pos] !== 10 && b[this.pos] !== 13) this.pos++;
    }
  }

  /** Reads what Acrobat, pdf.js and poppler accept: `--3` is -3, and a minus in the middle is skipped. */
  private number(s: number): Token {
    const b = this.bytes;
    let i = s, negative = false, value = 0, scale = 0;
    if (b[i] === 43) i++;
    else while (b[i] === 45) { negative = true; i++; }
    for (; ; i++) {
      const c = b[i]!;
      if (c >= 48 && c <= 57) {
        value = value * 10 + c - 48;
        scale *= 10;
      } else if (c === 46 && !scale) scale = 1;
      else if (c !== 45) break;
    }
    this.pos = i;
    if (scale > 1) value /= scale;
    return { t: 'num', v: negative ? -value : value, s, e: i };
  }

  private name(s: number): Token {
    const b = this.bytes;
    let i = s + 1, v = '';
    while (isRegular(b[i]!)) {
      const hi = b[i] === 35 ? hexValue(b[i + 1]!) : -1, lo = hi < 0 ? -1 : hexValue(b[i + 2]!);
      if (lo >= 0) { v += String.fromCharCode(hi * 16 + lo); i += 3; }
      else v += String.fromCharCode(b[i++]!);
    }
    this.pos = i;
    return { t: 'name', v, s, e: i };
  }

  private literal(s: number): Token {
    const b = this.bytes, out: number[] = [];
    let i = s + 1, depth = 1;
    for (; ;) {
      if (i >= b.length) throw new Error(`unterminated string at ${s}`);
      let c = b[i++]!;
      if (c === 40) depth++;
      else if (c === 41) { if (!--depth) break; }
      else if (c === 13) { if (b[i] === 10) i++; c = 10; }
      else if (c === 92) {
        c = b[i++]!;
        if (c === 13) { if (b[i] === 10) i++; continue; } // line continuation
        if (c === 10) continue;
        if (c >= 48 && c <= 55) {
          let v = c - 48;
          for (let n = 0; n < 2 && b[i]! >= 48 && b[i]! <= 55; n++) v = v * 8 + b[i++]! - 48;
          c = v & 255;
        } else c = ESCAPES[String.fromCharCode(c)] ?? c;
      }
      out.push(c);
    }
    this.pos = i;
    this.checkJoins(s, i);
    return { t: 'str', v: Uint8Array.from(out), s, e: i };
  }

  private hex(s: number): Token {
    const b = this.bytes, out: number[] = [];
    let i = s + 1, high = -1;
    for (; b[i] !== 62; i++) {
      if (i >= b.length) throw new Error(`unterminated hex string at ${s}`);
      const h = hexValue(b[i]!);
      if (h < 0) { if (isWhite(b[i]!)) continue; throw new Error(`bad hex string at ${s}`); }
      if (high < 0) high = h;
      else { out.push(high * 16 + h); high = -1; }
    }
    if (high >= 0) out.push(high * 16);
    this.pos = i + 1;
    this.checkJoins(s, i);
    return { t: 'str', v: Uint8Array.from(out), s, e: i + 1 };
  }

  private array(s: number): Token {
    const v: Token[] = [];
    this.enter(s + 1);
    while (!this.closes(93)) v.push(this.operand(s));
    this.depth--;
    return { t: 'arr', v, s, e: ++this.pos };
  }

  private dict(s: number): Token {
    const v: DictEntry[] = [];
    this.enter(s + 2);
    while (!this.closes(62)) {
      const key = this.operand(s);
      if (key.t !== 'name') throw new Error(`bad dictionary at ${s}`);
      v.push({ key: key.v, s: key.s, value: this.operand(s) });
    }
    if (this.bytes[this.pos + 1] !== 62) throw new Error(`bad dictionary at ${s}`);
    this.depth--;
    return { t: 'dict', v, s, e: this.pos += 2 };
  }

  private enter(pos: number) {
    if (++this.depth > 50) throw new Error('nested too deeply');
    this.pos = pos;
  }

  /** Skips whitespace and comments and tells whether the closing delimiter is next. */
  private closes(delimiter: number) {
    this.skipSpace();
    return this.bytes[this.pos] === delimiter;
  }

  private operand(container: number): Token {
    const token = this.next();
    if (!token || token.t === 'op') throw new Error(`unterminated container at ${container}`);
    return token;
  }
}

export function latin1(b: Uint8Array, s = 0, e = b.length) {
  let v = '';
  for (let i = s; i < e; i++) v += String.fromCharCode(b[i]!);
  return v;
}

export function fromLatin1(s: string) {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** Operators and how many operands they take; -1 for a variable number. */
const OPERATORS = new Map<string, number>();
const define = (count: number, names: string) => names.split(' ').forEach(n => OPERATORS.set(n, count));
define(0, 'b B b* B* BT ET BX EX EMC F f f* h n q Q S s W W* T*');
define(1, "w J j M i ri gs Tc Tw TL Tz Ts Tr Tj TJ ' g G MP BMC CS cs Do sh");
define(2, 'd l m Td TD DP BDC d0 Tf');
define(3, 'rg RG "');
define(4, 'v y re k K');
define(6, 'c cm Tm d1');
define(-1, 'sc scn SC SCN');

/**
 * Calls `onOp` for each operator with its operands. An inline image is one
 * operator, `BI`, that ends after `EI`. Operators nobody knows are an error, as readers disagree about them,
 * except between BX and EX, where the standard says to ignore them.
 */
export function forEachOp(
  bytes: Uint8Array,
  onOp: (op: string, args: Token[], start: number, end: number) => void,
  joins?: number[],
) {
  const lexer = new Lexer(bytes, 0, joins);
  let args: Token[] = [], compatibility = 0, token: Token | undefined;
  while ((token = lexer.next())) {
    if (token.t !== 'op') { args.push(token); continue; }
    if (token.v === 'BI') {
      skipInlineImage(lexer);
      lexer.checkJoins(token.e, lexer.pos);
      onOp('BI', [], token.s, lexer.pos);
    } else {
      const count = OPERATORS.get(token.v);
      if (token.v === 'BX') compatibility++;
      else if (token.v === 'EX') compatibility--;
      if (count === undefined) {
        if (compatibility <= 0) throw new Error(`unknown operator ${token.v}`);
      } else {
        if (args.length < count) throw new Error(`too few operands for ${token.v}`);
        // Like the common readers, drop surplus operands from the front.
        if (count >= 0 && args.length > count) args = args.slice(args.length - count);
        onOp(token.v, args, args[0]?.s ?? token.s, token.e);
      }
    }
    if (args.length) args = [];
  }
}

function skipInlineImage(lexer: Lexer) {
  const b = lexer.bytes, dict = new Map<string, Token>();
  for (; ;) {
    const key = lexer.next();
    if (key?.t === 'op' && key.v === 'ID') break;
    const value = lexer.next();
    if (key?.t !== 'name' || !value || value.t === 'op') throw new Error('bad inline image');
    dict.set(key.v, value);
  }
  if (isWhite(b[lexer.pos]!)) lexer.pos++; // exactly one: the next may be data
  const data = lexer.pos;

  // The size of an unfiltered image is known. Trust it if EI is really there.
  const length = inlineImageLength(dict);
  if (length !== undefined) {
    let i = data + length;
    while (isWhite(b[i]!)) i++;
    if (isImageEnd(b, i)) { lexer.pos = i + 2; return; }
  }
  // Otherwise look for an EI that is followed by something that reads as content.
  for (let i = data; i < b.length - 1; i++) {
    if (isImageEnd(b, i) && readsAsContent(b, i + 2)) { lexer.pos = i + 2; return; }
  }
  throw new Error('unterminated inline image');
}

const isImageEnd = (b: Uint8Array, i: number) => b[i] === 69 && b[i + 1] === 73 && !isRegular(b[i + 2]!);

function inlineImageLength(dict: Map<string, Token>): number | undefined {
  const get = (short: string, long: string) => dict.get(short) ?? dict.get(long);
  const num = (short: string, long: string) => {
    const t = get(short, long);
    return t?.t === 'num' ? t.v : undefined;
  };
  const exact = num('L', 'Length'); // PDF 2.0
  if (exact !== undefined) return exact;
  const w = num('W', 'Width'), h = num('H', 'Height');
  if (get('F', 'Filter') || w === undefined || h === undefined) return undefined;
  if (get('IM', 'ImageMask')?.v === 'true') return h * Math.ceil(w / 8);
  const space = get('CS', 'ColorSpace');
  const name = space?.t === 'arr' ? space.v[0]?.v : space?.v;
  const components = name === 'G' || name === 'DeviceGray' || name === 'I' || name === 'Indexed' ? 1
    : name === 'RGB' || name === 'DeviceRGB' ? 3
      : name === 'CMYK' || name === 'DeviceCMYK' ? 4 : 0;
  return components ? h * Math.ceil((w * components * (num('BPC', 'BitsPerComponent') ?? 8)) / 8) : undefined;
}

/** Whether a few operators, or the end of the data, follow `pos`. Image data practically never does that. */
function readsAsContent(b: Uint8Array, pos: number) {
  const lexer = new Lexer(b, pos);
  try {
    for (let ops = 0, args = 0; ops < 3;) {
      const token = lexer.next();
      if (!token) return args === 0;
      if (token.t !== 'op') { args++; continue; }
      if (token.v === 'BI') return true;
      if (args < (OPERATORS.get(token.v) ?? Infinity)) return false;
      ops++;
      args = 0;
    }
    return true;
  } catch {
    return false;
  }
}
