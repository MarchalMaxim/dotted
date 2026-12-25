import type { Rect } from './types.ts';

/**
 * A changed line is set in a stand-in font, so the less of it we replace, the
 * better it looks. This works out which printed words can stay as they are.
 */

/** Blank space between two printed words. `i` is the index of the space in the line's text. */
export interface Gap { i: number; left: number; right: number }
/** Known positions within a line: character `i` starts at `x`. */
export interface Anchor { i: number; x: number }

/** Pair each space in the text with the white gap on the page that lies nearest to where it should be. */
export function findGaps(str: string, anchors: Anchor[], width: (s: string) => number, white: [number, number][], size: number): Gap[] {
  const out: Gap[] = [];
  let from = 0;
  for (let i = 0; i < str.length; i++) {
    if (str[i] !== ' ' || str[i - 1] === ' ') continue;
    let a = 0;
    while (a < anchors.length - 2 && anchors[a + 1].i <= i) a++;
    const A = anchors[a], B = anchors[a + 1];
    if (!B) break;
    const whole = width(str.slice(A.i, B.i)) || 1;
    const guess = A.x + ((width(str.slice(A.i, i)) + width(' ') / 2) / whole) * (B.x - A.x);
    let best = -1, far = size * 1.1;
    for (let w = from; w < white.length; w++) {
      const d = Math.max(white[w][0] - guess, 0, guess - white[w][1]);
      if (d < far) { far = d; best = w; }
      if (white[w][0] > guess + size) break;
    }
    if (best >= 0) { out.push({ i, left: white[best][0], right: white[best][1] }); from = best + 1; }
  }
  return out;
}

export interface Rewording {
  text: string;
  was: string;
  /** Where the new words start. */
  x: number;
  /** What is taken off the page. */
  area: Rect;
  /** Squeeze needed to fit before the words that stay. */
  squeeze: number;
}

/**
 * The smallest run of whole words that turns `was` into `now`. `null` means the
 * whole line has to be replaced.
 */
export function reword(was: string, now: string, line: Rect & { size: number }, area: Rect, gaps: Gap[], width: (s: string) => number): Rewording | null {
  const end = line.x + line.w;
  let p = 0;
  while (p < was.length && p < now.length && was[p] === now[p]) p++;
  let q = 0;
  while (q < was.length - p && q < now.length - p && was[was.length - 1 - q] === now[now.length - 1 - q]) q++;

  // Back to the start of the word, forward to its end, at gaps we can locate.
  const startsWord = (i: number) => was.slice(0, i).endsWith(' ') && now.slice(0, i).endsWith(' ');
  const before = [...gaps].reverse().find(g => { const k = after(was, g.i); return k <= p && startsWord(k); });
  const start = before ? after(was, before.i) : 0;
  let next = gaps.find(g => g.i >= was.length - q && g.i >= start);
  const x = before ? before.right : line.x;
  const room = size(line);

  let squeeze = 1;
  if (next) {
    const text = now.slice(start, now.length - (was.length - next.i));
    const need = width(text), have = next.right - x - room.space;
    const loose = have - need > room.hole;
    if (!text.trim() || need * 0.9 > have || loose) next = undefined; // the rest of the line has to move
    else squeeze = Math.min(1, have / need);
  }
  if (!before && !next) return null;
  const stopWas = next ? next.i : was.length, stopNow = next ? now.length - (was.length - next.i) : now.length;
  const left = before ? (before.left + before.right) / 2 : area.x;
  const right = next ? (next.left + next.right) / 2 : Math.max(area.x + area.w, end);
  return { text: now.slice(start, stopNow), was: was.slice(start, stopWas), x, squeeze, area: { ...area, x: left, w: right - left } };
}

const size = (l: { size: number }) => ({ space: l.size * 0.2, hole: l.size * 0.9 });
const after = (s: string, i: number) => { while (s[i] === ' ') i++; return i; };

/** Runs of columns without ink, in points, from a strip of the page picture. */
export function whiteRuns(img: { data: Uint8ClampedArray; width: number; height: number }, x: number, scale: number, min: number): [number, number][] {
  const { data, width, height } = img;
  const lum = (o: number) => 0.3 * data[o] + 0.59 * data[o + 1] + 0.11 * data[o + 2];
  const hist = new Uint32Array(256);
  for (let o = 0; o < data.length; o += 4) hist[lum(o) | 0]++;
  const paper = hist.indexOf(Math.max(...hist));
  const out: [number, number][] = [];
  let start = -1;
  for (let c = 0; c <= width; c++) {
    let ink = c === width;
    for (let r = 0; r < height && !ink; r++) ink = Math.abs(lum((r * width + c) * 4) - paper) > 48;
    if (!ink) { if (start < 0) start = c; } else if (start >= 0) {
      if ((c - start) / scale >= min) out.push([x + start / scale, x + c / scale]);
      start = -1;
    }
  }
  return out;
}
