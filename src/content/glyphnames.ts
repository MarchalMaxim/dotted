/**
 * Encodings of simple fonts and the Unicode behind glyph names. Built mostly
 * from data the app ships anyway (pdf-lib's metrics, the platform's decoders)
 * so that it adds little to the download.
 */
import { StandardFontEmbedder, StandardFonts } from '@cantoo/pdf-lib';

const metrics = (font: StandardFonts) =>
  StandardFontEmbedder.for(font as unknown as Parameters<typeof StandardFontEmbedder.for>[0]);

export type Encoding = (code: number) => string; // glyph name, '' if none

/** Glyph names outside the Windows character set, each followed by its character. */
const EXTRA =
  'fraction⁄ fiﬁ flﬂ ffﬀ ffiﬃ fflﬄ breve˘ dotaccent˙ ring˚ hungarumlaut˝ ogonek˛ caronˇ Lslash\u0141 dotlessi\u0131 ' +
  'lslash\u0142 Dcroat\u0110 dcroat\u0111 lozenge◊ partialdiff∂ summation∑ product∏ radical√ infinity∞ integral∫ ' +
  'approxequal≈ notequal≠ lessequal≤ greaterequal≥ minus− Omega\u03A9 Delta\u2206 pi\u03C0 nbspace\u00A0 sfthyphen\u00AD ' +
  'circlecopyrt© middot· overscore¯ Euro€ bullet• periodcentered· mu\u00B5 onesuperior¹ arrowleft← arrowup↑ arrowright→ arrowdown↓ ' +
  'Hbar\u0126 hbar\u0127 Tbar\u0166 tbar\u0167 Eng\u014A eng\u014B kgreenlandic\u0138 IJ\u0132 ij\u0133 longs\u017F dotlessj\u0237 ' +
  'estimated℮ numero№ minute′ second″ element∈ checkbox☐ filledbox■ H22073□ H18533■ circle○ H18543▪ triagup▲ triagdn▼';

const ACCENTS: Record<string, string> = {
  grave: '\u0300', acute: '\u0301', circumflex: '\u0302', tilde: '\u0303', macron: '\u0304', breve: '\u0306',
  dotaccent: '\u0307', dieresis: '\u0308', ring: '\u030A', hungarumlaut: '\u030B', caron: '\u030C',
  commaaccent: '\u0327', cedilla: '\u0327', ogonek: '\u0328',
};
const ACCENTED = new RegExp(`^([A-Za-z])(${Object.keys(ACCENTS).join('|')})$`);
const GREEK = 'Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi Omicron Pi Rho . Sigma Tau Upsilon Phi Chi Psi Omega'
  .split(' ');

let byName: Map<string, string> | undefined;
let byChar: Map<string, string>;

function names() {
  if (byName) return byName;
  byName = new Map();
  for (const item of EXTRA.split(' ')) byName.set(item.slice(0, -1), item.slice(-1));
  GREEK.forEach((name, i) => {
    for (const [n, c] of [[name, 0x391 + i], [name.toLowerCase(), 0x3b1 + i]] as const) {
      if (!byName!.has(n)) byName!.set(n, String.fromCharCode(c));
    }
  });
  for (const font of [StandardFonts.Helvetica, StandardFonts.Symbol]) {
    const { encoding } = metrics(font);
    for (const u of encoding.supportedCodePoints) {
      const { name } = encoding.encodeUnicodeCodePoint(u);
      if (!byName.has(name)) byName.set(name, String.fromCodePoint(u));
    }
  }
  byChar = new Map([...byName].map(([n, c]) => [c, n]));
  byChar.set('\u00A0', 'space').set('\u00AD', 'hyphen');
  return byName;
}

export function unicodeOfName(name: string): string {
  const known = names().get(name);
  if (known) return known;
  let m = ACCENTED.exec(name);
  if (m) return (m[1]! + ACCENTS[m[2]!]).normalize('NFC');
  if ((m = /^uni((?:[0-9A-F]{4})+)$/.exec(name))) {
    return m[1]!.replace(/..../g, h => String.fromCharCode(parseInt(h, 16)));
  }
  if ((m = /^u([0-9A-F]{4,6})$/.exec(name)) && parseInt(m[1]!, 16) < 0x110000) return String.fromCodePoint(parseInt(m[1]!, 16));
  if ((m = /^([^.]+)\./.exec(name))) return unicodeOfName(m[1]!); // a.sc, one.oldstyle
  if (name.includes('_')) {
    const parts = name.split('_').map(unicodeOfName);
    return parts.includes('') ? '' : parts.join('');
  }
  return '';
}

/** Characters for codes 32 to 126 and then from 161 up; a space is an unused code. */
const STANDARD_UPPER = "¡¢£⁄¥ƒ§¤'“«‹›ﬁﬂ –†‡· ¶•‚„”»…‰ ¿ `´ˆ˜¯˘˙¨ ˚¸ ˝˛ˇ—                Æ ª    ŁØŒº     æ   ı  łøœß";

function standard(code: number): string {
  names();
  if (code === 39) return 'quoteright';
  if (code === 96) return 'quoteleft';
  if (code >= 32 && code < 127) return byChar.get(String.fromCharCode(code))!;
  const c = STANDARD_UPPER[code - 161];
  return !c || c === ' ' ? '' : byChar.get(c)!;
}

const decoded = (label: string): Encoding => {
  let table: string | undefined;
  return code => {
    names();
    table ??= new TextDecoder(label).decode(Uint8Array.from({ length: 256 }, (_, i) => i));
    return byChar.get(table[code]!) ?? '';
  };
};
const windows = decoded('windows-1252');

/** The built-in encoding of Symbol or ZapfDingbats. */
function builtIn(font: StandardFonts): Encoding {
  let table: string[] | undefined;
  return code => {
    if (!table) {
      table = [];
      const { encoding } = metrics(font);
      for (const u of encoding.supportedCodePoints) {
        const g = encoding.encodeUnicodeCodePoint(u);
        table[g.code] = g.name;
      }
    }
    return table[code] ?? '';
  };
}

export const ENCODINGS: Record<string, Encoding> = {
  StandardEncoding: standard,
  // Codes Windows leaves unused show a bullet.
  WinAnsiEncoding: code => windows(code) || (code > 32 ? 'bullet' : ''),
  MacRomanEncoding: decoded('macintosh'),
  Symbol: builtIn(StandardFonts.Symbol),
  ZapfDingbats: builtIn(StandardFonts.ZapfDingbats),
};

/** The standard 14 font that a font without its own widths stands for, if any. */
export function standardFont(baseFont: string): StandardFonts | undefined {
  const name = baseFont.replace(/^[A-Z]{6}\+/, '').replace(/[\s_]/g, '');
  if (/^Symbol/.test(name)) return StandardFonts.Symbol;
  if (/^ZapfDingbats/.test(name)) return StandardFonts.ZapfDingbats;
  const m = /^(?:(Arial|Helvetica)|(TimesNewRoman|Times)|(CourierNew|Courier))(?:PS)?(?:MT)?(?:[-,]?(?:Roman|Regular|(Bold)?(Italic|Oblique)?))?(?:MT)?$/.exec(name);
  if (!m) return undefined;
  const family = m[1] ? 'Helvetica' : m[2] ? 'Times' : 'Courier';
  const slant = m[5] ? (m[2] ? 'Italic' : 'Oblique') : '';
  const style = (m[4] ?? '') + slant || (m[2] ? 'Roman' : '');
  return (style ? `${family}-${style}` : family) as StandardFonts;
}

export const standardWidth = (font: StandardFonts, glyph: string): number | undefined =>
  metrics(font).font.getWidthOfGlyph(glyph) || undefined;
