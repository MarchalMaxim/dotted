/** Single rules of the detector on tiny drawings, and the smaller helpers. */
import { describe, expect, it } from 'vitest';
import { blankAt, bodySize, detectBlanks, freeSpot, toGray, type GrayPage } from '../../src/detect/index.ts';
import type { Blank, TextBox } from '../../src/types.ts';

const text = (str: string, x: number, y: number, w: number, size = 11): TextBox => ({ str, x, y: y - size * 0.8, w, h: size, size }) as TextBox;

/** A white page in points; everything is painted with filled rectangles. */
class Drawing {
  page: GrayPage;
  texts: TextBox[] = [];
  constructor(w = 400, h = 300, paper = 255) { this.page = { data: new Uint8Array(w * h * 4).fill(paper), width: w * 2, height: h * 2, scale: 2 }; }
  fill(x: number, y: number, w: number, h: number, tone = 0): this {
    const { data, width } = this.page;
    for (let j = Math.round(y * 2); j < Math.round((y + h) * 2); j++) data.fill(tone, j * width + Math.round(x * 2), j * width + Math.round((x + w) * 2));
    return this;
  }
  frame(x: number, y: number, w: number, h: number, tone = 0): this {
    return this.fill(x, y, w, 1, tone).fill(x, y + h - 1, w, 1, tone).fill(x, y, 1, h, tone).fill(x + w - 1, y, 1, h, tone);
  }
  /** Something like a word, standing on the baseline y. */
  word(str: string, x: number, y: number, size = 11): this {
    const n = str.length, step = size * 0.5;
    for (let i = 0; i < n; i++) if (str[i] !== ' ') this.fill(x + i * step, y - size * 0.5, 1, size * 0.5).fill(x + i * step, y - size * 0.5, step - 1.5, 1).fill(x + i * step + step - 2.5, y - size * 0.5, 1, size * 0.5);
    this.texts.push(text(str, x, y, n * step, size));
    return this;
  }
  find(): Blank[] { return detectBlanks(this.page, this.texts); }
}

describe('what is and what is not a blank', () => {
  it('a rule after a label', () => {
    const [b, ...rest] = new Drawing().word('Name', 40, 100).fill(75, 101, 200, 1).find();
    expect(rest).toEqual([]);
    expect(b!.kind).toBe('line');
    expect(b!.rect.x).toBeGreaterThan(70);
    expect(b!.rect.y + b!.rect.h).toBeCloseTo(101, 0);
    expect(b!.baseline).toBeCloseTo(99, 0);
  });
  it('not the edge of a flat tinted panel, a photo or a banner', () => {
    for (const tone of [245, 236, 200, 120, 40]) {
      const d = new Drawing().word('News', 40, 40).fill(40, 60, 300, 90, tone).word('Garden', 40, 170);
      expect(d.find(), `tone ${tone}`).toEqual([]);
    }
  });
  it('not a panel with words in it, nor a bar with a heading', () => {
    for (const tone of [245, 225, 200]) {
      expect(new Drawing().fill(40, 60, 300, 70, tone).word('Poplar', 48, 76).word('Notes', 40, 160).find()).toEqual([]);
      expect(new Drawing().fill(40, 60, 300, 16, tone).word('Methods', 44, 72).word('width', 50, 92).find()).toEqual([]);
    }
  });
  it('a tinted field without words, next to its label', () => {
    const found = new Drawing().word('Street', 40, 74).fill(110, 60, 220, 20, 232).find();
    expect(found.map(b => b.kind)).toEqual(['box']);
  });
  it('a bordered box under its label', () => {
    const found = new Drawing().word('Message', 40, 60).frame(40, 66, 300, 90, 120).find();
    expect(found).toHaveLength(1);
    expect(found[0]!.multiline).toBe(true);
  });
  it('not a box that nothing asks for', () => {
    expect(new Drawing().frame(40, 100, 300, 60).find()).toEqual([]);
  });
  it('not the odd empty cell of a filled table', () => {
    const d = new Drawing(400, 300);
    for (let r = 0; r < 6; r++) for (let c = 0; c < 4; c++) {
      d.frame(40 + c * 75, 60 + r * 20, 76, 21);
      if (!(r === 2 && c === 2) && !(r === 4 && c === 1)) d.word(r ? 'value' : 'Head', 44 + c * 75, 74 + r * 20, 9);
    }
    expect(d.find()).toEqual([]);
  });
  it('the empty column of a table', () => {
    const d = new Drawing(400, 300);
    for (let r = 0; r < 6; r++) for (let c = 0; c < 3; c++) {
      d.frame(40 + c * 100, 60 + r * 20, 101, 21);
      if (!r || c < 1) d.word(r ? 'Item' : 'Head', 44 + c * 100, 74 + r * 20, 9);
    }
    expect(d.find()).toHaveLength(10);
  });
  it('not a dashed line to cut along', () => {
    const d = new Drawing().word('Thank you for your order', 40, 60);
    for (let x = 20; x < 380; x += 10) d.fill(x, 100, 6, 1);
    expect(d.word('Payment advice', 40, 130, 14).find()).toEqual([]);
  });
  it('tick boxes with a caption, not without', () => {
    const found = new Drawing().frame(40, 60, 11, 11).word('Yes', 56, 70).frame(100, 60, 11, 11).word('No', 116, 70).find();
    expect(found.map(b => b.kind)).toEqual(['check', 'check']);
    expect(new Drawing().frame(40, 60, 11, 11).find()).toEqual([]);
  });
  it('nothing on empty or tiny pages', () => {
    expect(new Drawing().find()).toEqual([]);
    expect(detectBlanks({ data: new Uint8Array(4), width: 2, height: 2, scale: 2 }, [])).toEqual([]);
  });
});

describe('helpers', () => {
  it('toGray weighs colours and treats transparent as paper', () => {
    const g = toGray(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 255]), 4, 1, 2);
    expect([...g.data.slice(0, 3)]).toEqual([255, 0, 255]);
    expect(g.data[3]).toBeGreaterThan(50);
    expect(g.data[3]).toBeLessThan(100);
    expect(g.scale).toBe(2);
  });

  it('bodySize is the size of most letters, within limits', () => {
    expect(bodySize([])).toBe(11);
    expect(bodySize([text('Big title', 0, 30, 90, 24), text('a long line of ordinary text on the page', 0, 60, 200, 10)])).toBe(10);
    expect(bodySize([text('tiny print everywhere', 0, 30, 90, 5)])).toBe(8);
    expect(bodySize([text('HUGE', 0, 30, 90, 40)])).toBe(14);
  });

  const check = (x: number, y: number, s = 9): Blank => ({ kind: 'check', rect: { x, y, w: s, h: s }, size: 9 }) as Blank;
  const box = (x: number, y: number, w: number, h: number): Blank => ({ kind: 'box', rect: { x, y, w, h }, size: 11, baseline: y + 10 }) as Blank;

  it('blankAt prefers tick boxes, forgives near misses, and gives up far away', () => {
    const a = check(50, 50), b = box(20, 40, 200, 30), all = [b, a];
    expect(blankAt(all, { x: 54, y: 54 })).toBe(a);
    expect(blankAt(all, { x: 100, y: 55 })).toBe(b);
    expect(blankAt([a], { x: 66, y: 54 })).toBe(a);
    expect(blankAt([a], { x: 90, y: 54 })).toBeUndefined();
    expect(blankAt([b], { x: 100, y: 75 })).toBe(b);
    expect(blankAt([b], { x: 100, y: 75 }, 2)).toBeUndefined();
    const c = check(70, 50);
    expect(blankAt([a, c], { x: 66, y: 54 })).toBe(c);
  });

  it('freeSpot lines up with print on the same line and starts after it', () => {
    const d = new Drawing().word('Applicant', 40, 100);
    const beside = freeSpot(d.page, d.texts, { x: 160, y: 98 });
    expect(beside.x).toBe(160);
    expect(Math.abs(beside.baseline - 100)).toBeLessThanOrEqual(1);
    expect(beside.size).toBe(11);
    // Tapped on the words: start behind them.
    expect(freeSpot(d.page, d.texts, { x: 60, y: 97 }).x).toBeGreaterThan(88);
    // The picture alone is enough.
    expect(Math.abs(freeSpot(d.page, [], { x: 160, y: 98 }).baseline - 100)).toBeLessThanOrEqual(1);
    // Nothing near: the tap itself.
    const free = freeSpot(d.page, d.texts, { x: 200, y: 220 });
    expect(free.x).toBe(200);
    expect(Math.abs(free.baseline - 224)).toBeLessThan(2);
  });
});
