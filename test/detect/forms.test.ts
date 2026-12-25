/** Precision and recall on drawn pages with known blanks: clean, without a text layer, and as scans. */
import { describe, expect, it } from 'vitest';
import { detectBlanks } from '../../src/detect/index.ts';
import type { TextBox } from '../../src/types.ts';
import { load, names, scan, score, type Fixture, type ScanOptions } from './helpers.ts';

const all = names().map(load), forms = all.filter(f => f.blanks.length), plain = all.filter(f => !f.blanks.length);

function total(pages: Fixture[]) {
  let truth = 0, found = 0, hit = 0;
  for (const f of pages) {
    const s = score(f.blanks, detectBlanks(f.page, f.texts));
    truth += s.truth; found += s.found; hit += s.hit;
  }
  return { recall: hit / truth, precision: hit / found };
}

const bare = (f: Fixture): Fixture => ({ ...f, texts: [] });
const SCANS: Record<string, [ScanOptions, number, number]> = {
  'a good scan': [{ degrees: 0.5, blur: 0.8, noise: 4, jpeg: 0, shade: 0.1, seed: 1 }, 0.85, 0.87],
  'an ordinary scan': [{ degrees: -0.8, blur: 1, noise: 6, jpeg: 8, shade: 0.25, seed: 2 }, 0.8, 0.8],
  'a poor phone photo': [{ degrees: 1.2, blur: 1.2, noise: 8, jpeg: 12, shade: 0.35, seed: 3 }, 0.7, 0.68],
};

describe('all pages together', () => {
  it('clean pages', () => {
    const r = total(all);
    expect(r.recall).toBeGreaterThan(0.97);
    expect(r.precision).toBeGreaterThan(0.97);
  });
  it('clean pages without a text layer', () => {
    const r = total(all.map(bare));
    expect(r.recall).toBeGreaterThan(0.97);
    expect(r.precision).toBeGreaterThan(0.94);
  });
  for (const [name, [options, recall, precision]] of Object.entries(SCANS)) {
    it(name, () => {
      const r = total(all.map(f => scan(f, options)));
      expect(r.recall).toBeGreaterThan(recall);
      expect(r.precision).toBeGreaterThan(precision);
    }, 120_000);
  }
});

describe('forms', () => {
  it.each(forms.map(f => [f.name, f] as const))('%s', (_, f) => {
    const s = score(f.blanks, detectBlanks(f.page, f.texts));
    expect(s.hit / s.truth).toBeGreaterThanOrEqual(0.95);
    expect(s.hit / s.found).toBeGreaterThanOrEqual(0.95);
  });
});

// Articles, letters, invoices, accounts, slides, drawings, tinted panels, filled tables: nothing to fill in.
describe('pages that are not forms', () => {
  it.each(plain.map(f => [f.name, f] as const))('%s', (_, f) => {
    expect(detectBlanks(f.page, f.texts)).toEqual([]);
  });
});

describe("the app's sample form", () => {
  const sample = load('sample');
  const count = (f: Fixture) => {
    const n: Record<string, number> = {};
    for (const b of detectBlanks(f.page, f.texts)) n[b.kind] = (n[b.kind] ?? 0) + 1;
    return n;
  };
  const expected = { line: 8, comb: 1, check: 6, box: 3 };
  it('is found completely, with and without text', () => {
    expect(count(sample)).toEqual(expected);
    expect(count(bare(sample))).toEqual(expected);
  });
  it('is found completely on a slightly crooked scan', () => {
    // The long "Address" and "Email" rules climb several points over their length.
    const s = scan(sample, SCANS['a good scan']![0]);
    expect(score(s.blanks, detectBlanks(s.page, [])).missed).toEqual([]);
  });
  it('knows round from square, one line from many, and comes in reading order', () => {
    const found = detectBlanks(sample.page, sample.texts);
    expect(found.filter(b => b.round)).toHaveLength(2);
    expect(found.filter(b => b.multiline)).toHaveLength(1);
    expect(found.find(b => b.kind === 'comb')!.cells).toHaveLength(9);
    expect(found.map(b => b.kind).join(' ')).toBe('line line line line line line comb check check check check check check box box box line line');
    const first = found[0]!;
    expect(first.baseline).toBeGreaterThan(152);
    expect(first.baseline).toBeLessThan(155);
    for (const b of found) expect(b.size).toBeGreaterThanOrEqual(7);
  });
  it('works at a scale that is not a whole number', () => {
    // Large pages are rendered smaller to save memory.
    const { data, width, height } = sample.page, k = 0.75, W = Math.floor(width * k), H = Math.floor(height * k), out = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const u = x / k, v = y / k, p = Math.min(width - 2, u | 0), q = Math.min(height - 2, v | 0), s = u - p, t = v - q, j = q * width + p;
      out[y * W + x] = (data[j]! * (1 - s) + data[j + 1]! * s) * (1 - t) + (data[j + width]! * (1 - s) + data[j + width + 1]! * s) * t;
    }
    const found = detectBlanks({ data: out, width: W, height: H, scale: 1.5 }, sample.texts as TextBox[]);
    expect(score(sample.blanks, found).hit).toBeGreaterThanOrEqual(17);
  });
});

it('is quick enough for a phone', () => {
  const f = load('dense');
  for (let i = 0; i < 4; i++) detectBlanks(f.page, f.texts);
  const times = Array.from({ length: 5 }, () => { const t = performance.now(); detectBlanks(f.page, f.texts); return performance.now() - t; });
  // Usually 50 to 100 ms; the limit is loose because test machines are shared.
  expect(Math.min(...times)).toBeLessThan(300);
});
