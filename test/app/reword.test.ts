import { describe, expect, it } from 'vitest';
import { findGaps, reword, type Gap } from '../../src/reword.ts';

// A pretend font: every character is 5 points wide.
const width = (s: string) => s.length * 5;
const line = (s: string) => ({ x: 100, y: 50, w: width(s), h: 10, size: 10 });
const area = (s: string) => ({ x: 99.5, y: 49, w: width(s) + 1, h: 11 });
const gaps = (s: string): Gap[] => [...s].flatMap((c, i) => (c === ' ' ? [{ i, left: 100 + i * 5, right: 105 + i * 5 }] : []));
const run = (a: string, b: string) => reword(a, b, line(a), area(a), gaps(a), width);

describe('reword', () => {
  it('replaces one word in the middle and leaves the rest', () => {
    const r = run('due on 14 March at noon', 'due on 15 March at noon')!;
    expect(r.text).toBe('15');
    expect(r.was).toBe('14');
    expect(r.x).toBe(135);
    expect(r.area.x).toBeCloseTo(132.5);
    expect(r.area.x + r.area.w).toBeCloseTo(147.5);
  });
  it('replaces the last word up to the end of the line', () => {
    const r = run('Total: 100', 'Total: 125.50')!;
    expect([r.text, r.was]).toEqual(['125.50', '100']);
  });
  it('replaces the first word', () => {
    const r = run('Jon Smith', 'Jan Smith')!;
    expect([r.text, r.was, r.x]).toEqual(['Jan', 'Jon', 100]);
  });
  it('moves the rest of the line along when the new words need more room', () => {
    const r = run('meet at noon today', 'meet at half past eleven today')!;
    expect([r.text, r.was]).toEqual(['half past eleven today', 'noon today']);
  });
  it('closes the hole when words are taken out', () => {
    const r = run('one two three four', 'one four')!;
    expect([r.text, r.was]).toEqual(['four', 'two three four']);
  });
  it('adds a word at the end', () => {
    const r = run('see you there', 'see you there soon')!;
    expect(r.text).toBe('there soon');
  });
  it('gives up when no gap can be found', () => {
    expect(reword('a b', 'a c', line('a b'), area('a b'), [], width)).toBeNull();
  });
  it('always reads as the new text, whatever the change', () => {
    const words = ['a', 'bb', 'ccc', 'dd', 'ccc', 'a'];
    for (let n = 0; n < 400; n++) {
      const pick = () => Array.from({ length: 1 + ((n * 7) % 5) }, (_, i) => words[(n * 3 + i * (n % 4) + Math.floor(n / 9)) % 6]).join(' ');
      const was = pick(), now = pick().split(' ').reverse().join(' ') + (n % 3 ? '' : ' x');
      if (was === now) continue;
      const r = run(was, now);
      if (!r) continue;
      const at = Math.round((r.x - 100) / 5);
      expect(was.slice(0, at) + r.text + was.slice(at + r.was.length)).toBe(now);
    }
  });
});

describe('findGaps', () => {
  it('matches spaces to white runs even when the widths are only roughly known', () => {
    const s = 'the quick brown fox';
    const white: [number, number][] = [[116, 120], [147, 151], [178, 183]];
    const g = findGaps(s, [{ i: 0, x: 100 }, { i: s.length, x: 200 }], width, white, 10);
    expect(g.map(v => [v.i, v.left])).toEqual([[3, 116], [9, 147], [15, 178]]);
  });
});
