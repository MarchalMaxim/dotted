import { describe, expect, it } from 'vitest';
import { CMap } from '../../src/content/cmap.ts';
import { ENCODINGS, standardFont, unicodeOfName } from '../../src/content/glyphnames.ts';
import { forEachOp, fromLatin1, latin1, Lexer, type Token } from '../../src/content/tokens.ts';

const one = (s: string) => new Lexer(fromLatin1(s)).next()!;
const value = (s: string) => one(s).v;
const text = (s: string) => latin1(one(s).v as Uint8Array);
const ops = (s: string | Uint8Array) => {
  const out: string[] = [], bytes = typeof s === 'string' ? fromLatin1(s) : s;
  forEachOp(bytes, (op, args) => out.push([...args.map(a => latin1(bytes, a.s, a.e)), op].join(' ')));
  return out;
};

describe('tokens', () => {
  it('reads numbers in odd forms', () => {
    for (const [s, n] of [['-.5', -0.5], ['1.', 1], ['--3', -3], ['+7', 7], ['.', 0], ['-', 0], ['12.25', 12.25], ['1-2', 12], ['007', 7]] as const) {
      expect((value(s) as number) + 0).toBe(n);
    }
  });
  it('reads names', () => {
    expect(value('/A#42C')).toBe('ABC');
    expect(value('/a#b')).toBe('a#b');
    expect(value('/ x')).toBe('');
    expect(one('/Name(x)').e).toBe(5);
  });
  it('reads strings', () => {
    expect(text('(a(b)c\\)\\\\)')).toBe('a(b)c)\\');
    expect(text('(\\101\\7\\0501\\n\\q)')).toBe('A\x07(1\nq');
    expect(text('(a\\\r\nb\r\nc)')).toBe('ab\nc');
    expect(text('<48 65\n6C6>')).toBe('Hel`');
    expect(() => one('(abc')).toThrow();
    expect(() => one('<4x>')).toThrow();
  });
  it('reads containers, constants and comments', () => {
    const t = one('% hello\n[1 [(x)] % ] \n true]') as Token & { t: 'arr' };
    expect(t.v.map(x => x.t)).toEqual(['num', 'arr', 'const']);
    const d = one('<</A 1/B<</C(>>)>>>>') as Token & { t: 'dict' };
    expect(d.v.map(e => e.key)).toEqual(['A', 'B']);
    expect(() => one('[1 2')).toThrow();
    expect(() => one('['.repeat(1000))).toThrow('nested');
    expect(() => one('[1 Tj]')).toThrow();
  });
  it('keeps byte ranges and drops surplus operands from the front', () => {
    expect(ops('q 9 1 0 0 1 5 5 cm/F1 12 Tf(a)Tj Q')).toEqual(['q', '1 0 0 1 5 5 cm', '/F1 12 Tf', '(a) Tj', 'Q']);
    expect(() => ops('1 Td')).toThrow();
  });
  it('allows unknown operators only in a compatibility section', () => {
    expect(ops('BX 1 2 foo EX q')).toEqual(['BX', 'EX', 'q']);
    expect(() => ops('1 2 foo q')).toThrow();
  });
  it('takes inline images as one operator', () => {
    // Unfiltered data of known length, full of traps.
    expect(ops('BI /W 8 /H 1 /CS /G /BPC 8 ID  EI q Q\nEI Q')).toEqual(['BI', 'Q']);
    expect(ops('BI /W 16 /H 2 /IM true ID EI\nEEI q')).toEqual(['BI', 'q']);
    // Filtered: an "EI" that is not followed by content does not count.
    expect(ops('BI /W 9 /H 9 /F /Fl ID \x01\x02 EI \x03\x04 EI (x EI\nq 1 w Q')).toEqual(['BI', 'q', '1 w', 'Q']);
    expect(ops('BI /W 9 /H 9 /F [/AHx] ID 00ff>EI Q')).toEqual(['BI', 'Q']);
    expect(() => ops('BI /W 9 /H 9 /F /Fl ID \x01\x02')).toThrow();
  });
});

describe('cmap', () => {
  const parse = (s: string) => CMap.parse(fromLatin1(s));
  it('reads codespaces of mixed length, characters and ranges', () => {
    const map = parse(`%!PS\n/WMode 1 def 2 begincodespacerange <00> <80> <8140> <9ffc> endcodespacerange
      1 begincidchar <20> 1 endcidchar 2 begincidrange <21> <7e> 100 <8140> <817e> 633 endcidrange { pop } def`);
    expect(map.vertical).toBe(true);
    const bytes = Uint8Array.from([0x20, 0x81, 0x41, 0x81, 0x20, 0xff]);
    expect([0, 1, 3, 5].map(i => map.codeLength(bytes, i))).toEqual([1, 2, 0, 0]);
    expect([0x20, 0x22, 0x8141, 0x7f].map(c => map.lookup(c))).toEqual([1, 101, 634, undefined]);
  });
  it('reads Unicode', () => {
    const map = parse('beginbfchar <01> <00660069> endbfchar 3 beginbfrange <10> <12> <0041> <20> <21> [<0078> <D83DDE00>] <30><31><d83dde00> endbfrange');
    expect([1, 0x12, 0x20, 0x21, 0x31, 0x40].map(c => map.lookup(c))).toEqual(['fi', 'C', 'x', '😀', '😁', undefined]);
  });
  it('names a base it does not have', () => {
    expect(parse('/90ms-RKSJ-H usecmap').missingBase).toBe('90ms-RKSJ-H');
    expect(parse('/Identity-V usecmap')).toMatchObject({ missingBase: '', vertical: true });
  });
});

describe('glyph names', () => {
  it('knows the encodings', () => {
    const upper = { 161: 'exclamdown', 174: 'fi', 178: 'dagger', 180: 'periodcentered', 191: 'questiondown', 193: 'grave', 200: 'dieresis', 202: 'ring', 207: 'caron', 208: 'emdash', 225: 'AE', 227: 'ordfeminine', 232: 'Lslash', 235: 'ordmasculine', 241: 'ae', 245: 'dotlessi', 251: 'germandbls' };
    for (const [code, name] of Object.entries(upper)) expect(ENCODINGS.StandardEncoding!(+code)).toBe(name);
    for (const code of [160, 176, 181, 209, 224, 226, 240, 252]) expect(ENCODINGS.StandardEncoding!(code)).toBe('');
    expect([39, 65, 96].map(ENCODINGS.StandardEncoding!)).toEqual(['quoteright', 'A', 'quoteleft']);
    expect([39, 128, 129, 160, 173, 233].map(ENCODINGS.WinAnsiEncoding!)).toEqual(['quotesingle', 'Euro', 'bullet', 'space', 'hyphen', 'eacute']);
    expect([128, 202, 222].map(ENCODINGS.MacRomanEncoding!)).toEqual(['Adieresis', 'space', 'fi']);
    expect([97, 0xa5].map(ENCODINGS.Symbol!)).toEqual(['alpha', 'infinity']);
  });
  it('turns names into Unicode', () => {
    const names = { A: 'A', eacute: 'é', Scaron: 'Š', gcommaaccent: 'ģ', uni20AC: '€', u1F600: '😀', 'a.sc': 'a', f_f_i: 'ffi', alpha: 'α', Omega: 'Ω', nonsense: '', '.notdef': '' };
    for (const [name, char] of Object.entries(names)) expect(unicodeOfName(name)).toBe(char);
  });
  it('recognises the standard fonts under other names', () => {
    const fonts = { Helvetica: 'Helvetica', 'ArialMT': 'Helvetica', 'Arial,Bold': 'Helvetica-Bold', 'Arial-BoldItalicMT': 'Helvetica-BoldOblique', TimesNewRomanPSMT: 'Times-Roman', 'TimesNewRomanPS-ItalicMT': 'Times-Italic', 'Courier New,Bold': 'Courier-Bold', 'ABCDEF+Times-Roman': 'Times-Roman', ArialNarrow: undefined, Calibri: undefined };
    for (const [name, std] of Object.entries(fonts)) expect(standardFont(name)).toBe(std);
  });
});
