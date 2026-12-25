import { describe, expect, it } from 'vitest';
import type { GrayPage } from '../../src/detect/index.ts';
import { wordAt } from '../../src/scan.ts';

const scale = 2;
function paper(w: number, h: number, tone = 250): GrayPage {
  return { data: new Uint8Array(w * scale * h * scale).fill(tone), width: w * scale, height: h * scale, scale } as GrayPage;
}
/** Letters are blocks of ink, in points. */
function block(p: GrayPage, x: number, y: number, w: number, h: number, tone = 30) {
  for (let j = y * scale; j < (y + h) * scale; j++) for (let i = x * scale; i < (x + w) * scale; i++) p.data[Math.round(j) * p.width + Math.round(i)] = tone;
}
/** A word of letters 4 wide with gaps of 1; the last one hangs below the baseline. */
function word(p: GrayPage, x: number, y: number, letters: number) {
  for (let k = 0; k < letters; k++) block(p, x + k * 5, y, 4, k === letters - 1 ? 10.5 : 8);
}

describe('wordAt', () => {
  const page = paper(200, 100);
  word(page, 40, 40, 5);
  word(page, 70, 40, 4);
  it('finds the word under the finger, not its neighbour', () => {
    const w = wordAt(page, { x: 50, y: 44 })!;
    expect(w.rect.x).toBeCloseTo(39.2, 0);
    expect(w.rect.x + w.rect.w).toBeCloseTo(64.8, 0);
    expect(w.baseline).toBeCloseTo(48, 0);
    expect(w.size).toBeGreaterThan(9);
    expect(w.size).toBeLessThan(13);
  });
  it('finds nothing on bare paper', () => { expect(wordAt(page, { x: 150, y: 80 })).toBeNull(); });
  it('does not take a rule for a word', () => {
    const p = paper(300, 100);
    block(p, 10, 50, 280, 1);
    expect(wordAt(p, { x: 100, y: 50 })).toBeNull();
  });
  it('does not see words in a photo', () => {
    const p = paper(200, 100);
    let s = 7;
    for (let i = 0; i < p.data.length; i++) p.data[i] = (s = (s * 16807) % 2147483647) % 256;
    expect(wordAt(p, { x: 100, y: 50 })).toBeNull();
  });
});
