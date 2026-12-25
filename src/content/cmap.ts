/** Embedded CMaps: character code to CID (/Encoding) or to Unicode (/ToUnicode). */
import { Lexer, type Token } from './tokens.ts';

interface CodeRange { lo: number; hi: number; bytes: number }

export class CMap {
  vertical = false;
  /** Name of a CMap this one builds on, when that is not one we have. */
  missingBase = '';
  /** Part of the CMap could not be read. */
  broken = false;
  readonly codespaces: CodeRange[] = [];
  private readonly single = new Map<number, number | string>();
  private readonly ranges: { lo: number; hi: number; to: number | string }[] = [];

  /** Length in bytes of the code at `i`, or 0 if it is in no codespace range. */
  codeLength(b: Uint8Array, i: number): number {
    for (let n = 1, code = 0; n <= 4 && i + n <= b.length; n++) {
      code = code * 256 + b[i + n - 1]!;
      // Each byte has to be within the range of that byte, not just the number as a whole.
      if (this.codespaces.some(r => {
        if (r.bytes !== n) return false;
        for (let k = 0, lo = r.lo, hi = r.hi, c = code; k < n; k++) {
          if (c % 256 < lo % 256 || c % 256 > hi % 256) return false;
          lo = Math.floor(lo / 256); hi = Math.floor(hi / 256); c = Math.floor(c / 256);
        }
        return true;
      })) return n;
    }
    return 0;
  }

  /** What a code maps to: a CID, or Unicode text. */
  lookup(code: number): number | string | undefined {
    const direct = this.single.get(code);
    if (direct !== undefined) return direct;
    const range = this.ranges.find(r => code >= r.lo && code <= r.hi);
    if (!range) return undefined;
    const step = code - range.lo;
    if (typeof range.to === 'number') return range.to + step;
    // Only the last UTF-16 unit counts up.
    const last = range.to.length - 1;
    return range.to.slice(0, last) + String.fromCharCode(range.to.charCodeAt(last) + step);
  }

  static identity(vertical: boolean) {
    const map = new CMap();
    map.vertical = vertical;
    map.codespaces.push({ lo: 0, hi: 0xffff, bytes: 2 });
    map.ranges.push({ lo: 0, hi: 0xffff, to: 0 });
    return map;
  }

  /** `base` is the parsed /UseCMap, if any. */
  static parse(bytes: Uint8Array, base?: CMap): CMap {
    const map = new CMap();
    const inherit = (from: CMap) => {
      map.vertical = from.vertical;
      map.missingBase = from.missingBase;
      map.codespaces.push(...from.codespaces);
      map.ranges.push(...from.ranges);
      from.single.forEach((v, k) => map.single.set(k, v));
    };
    if (base) inherit(base);

    const lexer = new Lexer(bytes);
    let args: Token[] = [];
    for (; ;) {
      let token;
      try { token = lexer.next(); } catch { map.broken = true; }
      if (!token) return map;
      if (token.t !== 'op') { args.push(token); continue; }
      const a = args;
      args = [];
      switch (token.v) {
        case 'def': {
          const [key, value] = a.slice(-2);
          if (key?.v === 'WMode' && value?.t === 'num') map.vertical = value.v === 1;
          break;
        }
        case 'usecmap': {
          const name = a.at(-1)?.v;
          if (base) break;
          if (name === 'Identity-H' || name === 'Identity-V') inherit(CMap.identity(name === 'Identity-V'));
          else map.missingBase = String(name);
          break;
        }
        case 'endcodespacerange':
          for (let i = 0; i + 1 < a.length; i += 2) {
            const lo = a[i]!, hi = a[i + 1]!;
            if (lo.t === 'str' && hi.t === 'str') {
              map.codespaces.push({ lo: codeOf(lo), hi: codeOf(hi), bytes: hi.v.length });
            }
          }
          break;
        case 'endcidchar':
        case 'endbfchar':
          for (let i = 0; i + 1 < a.length; i += 2) {
            const to = target(a[i + 1]!);
            if (to !== undefined) map.single.set(codeOf(a[i]!), to);
          }
          break;
        case 'endcidrange':
        case 'endbfrange':
          for (let i = 0; i + 2 < a.length; i += 3) {
            const lo = codeOf(a[i]!), hi = codeOf(a[i + 1]!), dst = a[i + 2]!;
            if (dst.t === 'arr') {
              dst.v.forEach((t, k) => { const to = target(t); if (to !== undefined) map.single.set(lo + k, to); });
            } else {
              const to = target(dst);
              if (to !== undefined) map.ranges.push({ lo, hi, to });
            }
          }
      }
    }
  }
}

function codeOf(t: Token): number {
  if (t.t === 'num') return t.v;
  if (t.t !== 'str') return -1;
  return t.v.reduce((n, byte) => n * 256 + byte, 0);
}

function target(t: Token): number | string | undefined {
  if (t.t === 'num') return t.v;
  if (t.t !== 'str') return undefined;
  if (t.v.length === 1) return String.fromCharCode(t.v[0]!);
  let s = '';
  for (let i = 0; i + 1 < t.v.length; i += 2) s += String.fromCharCode(t.v[i]! * 256 + t.v[i + 1]!);
  return s;
}
