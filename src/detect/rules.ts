/** Straight horizontal and vertical rules, found as long even runs of contrast. */
import type { Contrast } from './image.ts';

/**
 * A rule. `a` and `b` run along it, `at` is its position across at its middle
 * and `slope` its lean (scans are never quite straight). All in pixels.
 */
export interface Rule {
  a: number;
  b: number;
  at: number;
  slope: number;
  thick: number;
  /** Mean contrast. */
  dark: number;
  /** Made of dots or dashes. */
  leader?: boolean;
  /** Not drawn at all, only the edge between two tones: a tinted panel, a photo, a banner. */
  step?: boolean;
}

export const posAt = (r: Rule, along: number) => r.at + r.slope * (along - (r.a + r.b) / 2);

/** Growable list of runs; plain number arrays per field keep it cheap. */
class Runs {
  line: number[] = [];
  a: number[] = [];
  b: number[] = [];
  sum: number[] = [];
  add(line: number, a: number, b: number, sum: number): void {
    this.line.push(line); this.a.push(a); this.b.push(b); this.sum.push(sum);
  }
}

/**
 * A run goes on while the contrast stays above `faint` and does not suddenly
 * halve. A drawn rule is even along its length; a row of (blurred) text flickers
 * and so falls apart into runs too short to matter. Looking at two adjacent rows
 * at once lets a slightly slanted hairline stay in one piece.
 */
export function horizontalRules(k: Contrast, W: number, H: number, scale: number): Rule[] {
  return link(scanRows(k.c, W, H, k.faint, 5 * scale), scale, 2.5);
}

function scanRows(c: Uint8Array, W: number, H: number, faint: number, min: number): Runs {
  const runs = new Runs();
  for (let y = 0; y < H - 1; y++) {
    const o = y * W;
    let start = -1, avg = 0, sum = 0;
    for (let x = 0; x <= W; x++) {
      let v = 0;
      if (x < W) {
        v = c[o + x]!;
        const d = c[o + x + W]!;
        if (d > v) v = d;
      }
      if (start >= 0 && v > faint && v * 2.2 > avg) {
        // Letters touching a pale rule must not drag the average up.
        if (v > avg * 1.3) v = avg * 1.3;
        sum += v;
        avg += (v - avg) * 0.1;
        continue;
      }
      if (start >= 0 && x - start >= min) runs.add(y, start, x, sum);
      if (v > faint) { start = x; avg = v; sum = v; } else start = -1;
    }
  }
  return runs;
}

/** The same turned by 90 degrees, but walking row by row to stay friendly to the cache. */
export function verticalRules(k: Contrast, W: number, H: number, scale: number): Rule[] {
  const { c, faint } = k, runs = new Runs(), min = 7 * scale;
  const start = new Int32Array(W).fill(-1), avg = new Float32Array(W), sum = new Float32Array(W);
  for (let y = 0; y <= H; y++) {
    const o = y * W;
    for (let x = 0; x < W - 1; x++) {
      let v = 0;
      if (y < H) {
        v = c[o + x]!;
        const d = c[o + x + 1]!;
        if (d > v) v = d;
      }
      const s = start[x]!;
      if (s < 0) {
        if (v > faint) { start[x] = y; avg[x] = v; sum[x] = v; }
        continue;
      }
      const m = avg[x]!;
      if (v > faint && v * 2.2 > m) {
        if (v > m * 1.3) v = m * 1.3;
        sum[x]! += v;
        avg[x] = m + (v - m) * 0.1;
        continue;
      }
      if (y - s >= min) runs.add(x, s, y, sum[x]!);
      if (v > faint) { start[x] = y; avg[x] = v; sum[x] = v; } else start[x] = -1;
    }
  }
  // Runs were closed in order of their end; linking wants them line by line.
  const order = runs.line.map((_, i) => i).sort((i, j) => runs.line[i]! - runs.line[j]! || runs.a[i]! - runs.a[j]!);
  const sorted = new Runs();
  for (const i of order) sorted.add(runs.line[i]!, runs.a[i]!, runs.b[i]!, runs.sum[i]!);
  return link(sorted, scale, 2.5);
}

/**
 * For scans: how far each pixel stands out against what lies `reach` above AND
 * below it, after averaging along the row. Averaging evens out the grain that
 * would break a pale rule into pieces; asking for both sides leaves out the body
 * of letters and the edges of dark areas, which averaging alone would turn into rules.
 */
function ridges(lum: Uint8Array, W: number, H: number, reach: number): Uint8Array {
  const SPAN = 13, half = SPAN >> 1, even = new Uint8Array(W * H), out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const o = y * W;
    let sum = 0;
    for (let x = 0; x < SPAN; x++) sum += lum[o + x]!;
    for (let x = half; x < W - half - 1; x++) {
      even[o + x] = sum / SPAN;
      sum += lum[o + x + half + 1]! - lum[o + x - half]!;
    }
  }
  const d = reach * W;
  for (let i = d; i < W * H - d; i++) {
    const u = even[i - d]!, v = even[i + d]!, r = (u < v ? u : v) - even[i]!;
    if (r > 0) out[i] = r;
  }
  return out;
}

/** Turn the page on its side, so that upright rules can be looked for as flat ones. */
export function turned(src: Uint8Array, W: number, H: number): Uint8Array {
  const out = new Uint8Array(W * H), T = 32;
  for (let ty = 0; ty < H; ty += T) for (let tx = 0; tx < W; tx += T) {
    const ye = Math.min(H, ty + T), xe = Math.min(W, tx + T);
    for (let y = ty; y < ye; y++) for (let x = tx; x < xe; x++) out[x * H + y] = src[y * W + x]!;
  }
  return out;
}

/** Pale or grainy rules on a scan, which fall to pieces when looked at pixel by pixel. */
export function paleRules(lum: Uint8Array, W: number, H: number, scale: number): Rule[] {
  const reach = Math.max(2, Math.round(1.5 * scale)), c = ridges(lum, W, H, reach);
  // What the grain alone comes to; it is zero on half the page or more.
  const hist = new Uint32Array(256);
  let n = 0;
  for (let i = 0; i < c.length; i += 7, n++) hist[c[i]!]!++;
  let grain = 0;
  for (let seen = 0; grain < 255 && (seen += hist[grain]!) < n * 0.8; grain++);
  const runs = scanRows(c, W, H, Math.max(4, grain * 2.2), 12 * scale);
  // Letters come and go along a row, a rule is there all the time.
  return link(runs, scale, 6).filter(r => {
    if (r.b - r.a < 18 * scale) return false;
    let there = 0, m = 0, crowded = 0;
    for (let x = Math.ceil(r.a); x < r.b; x++, m++) {
      const y = Math.round(posAt(r, x));
      if (y < reach + 1 || y >= H - reach - 1) continue;
      const i = y * W + x, dark = Math.min(lum[i]!, lum[i - W]!, lum[i + W]!);
      if (Math.max(lum[i - (reach + 1) * W]!, lum[i + (reach + 1) * W]!) - dark > r.dark * 0.35) there++;
      // Print close above and below, much darker: this is the gap between two lines of text.
      for (let d = reach + 1; d <= 3 * scale; d++) {
        if (y - d < 0 || y + d >= H) break;
        if (Math.min(lum[i - d * W]!, lum[i + d * W]!) < dark - 25) { crowded++; break; }
      }
    }
    return there > m * 0.82 && (r.dark > 30 || crowded < m * 0.3);
  });
}

/** Join runs on neighbouring lines into rules, then rules end to end. */
function link(runs: Runs, scale: number, reach: number): Rule[] {
  const n = runs.a.length, parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (i: number) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  const { line, a, b } = runs, gap = scale * 1.5;
  let back = 0;
  for (let i = 0; i < n; i++) {
    while (line[back]! < line[i]! - 2) back++;
    const dark = runs.sum[i]! / (b[i]! - a[i]!);
    for (let j = back; j < i; j++) {
      const apart = Math.max(a[j]! - b[i]!, a[i]! - b[j]!);
      if (apart > gap) continue;
      // End to end but on another line: the foot of a digit next to an underline.
      if (apart > -3 * scale && line[i]! - line[j]! > 0 && Math.min(b[i]! - a[i]!, b[j]! - a[j]!) < 12 * scale) continue;
      // The pale edge of a tinted area beside a black rule is a thing of its own.
      const other = runs.sum[j]! / (b[j]! - a[j]!);
      if (dark < other * 4 && other < dark * 4) parent[find(j)] = find(i);
    }
  }

  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const root = find(i), g = groups.get(root);
    if (g) g.push(i); else groups.set(root, [i]);
  }
  const out: Rule[] = [];
  for (const g of groups.values()) {
    let rule = fit(runs, g, scale);
    if (!rule) {
      // Something else hangs on it. The rule itself is the long runs among them.
      let from = Infinity, to = -Infinity;
      for (const i of g) { from = Math.min(from, a[i]!); to = Math.max(to, b[i]!); }
      let long = g.filter(i => b[i]! - a[i]! > (to - from) * 0.4 && b[i]! - a[i]! > 24 * scale);
      const dark = (i: number) => runs.sum[i]! / (b[i]! - a[i]!), most = Math.max(0, ...long.map(dark));
      long = long.filter(i => dark(i) > most * 0.6);
      if (long.length) rule = fit(runs, long, scale);
    }
    if (rule) out.push(rule);
  }
  return joinEnds(out, scale, reach);
}

/** Least-squares line through a group of runs; nothing if the group is too thick to be a rule. */
function fit(runs: Runs, group: number[], scale: number): Rule | undefined {
  let w = 0, x = 0, y = 0, xx = 0, xy = 0, total = 0;
  let from = Infinity, to = -Infinity, lo = Infinity, hi = -Infinity;
  for (const i of group) {
    const a = runs.a[i]!, b = runs.b[i]!, len = b - a, m = (a + b) / 2, at = runs.line[i]! + 1;
    w += len; x += len * m; y += len * at;
    xx += len * (m * m + len * len / 12); xy += len * m * at;
    total += runs.sum[i]!;
    if (a < from) from = a;
    if (b > to) to = b;
    if (at < lo) lo = at;
    if (at > hi) hi = at;
  }
  const len = to - from, mx = x / w, my = y / w;
  let slope = len > 30 * scale ? (xy / w - mx * my) / (xx / w - mx * mx) : 0;
  if (Math.abs(slope) > 0.06) slope = 0;
  // A blob (picture, dense smudge) is far thicker than the lean explains.
  if (hi - lo > Math.abs(slope) * len + 5 * scale) return;
  return {
    a: from, b: to, at: my + slope * ((from + to) / 2 - mx), slope,
    // Runs look at two lines at a time, hence one too many.
    thick: Math.max(1, w / len - 1), dark: total / w,
  };
}

/** Close small gaps between pieces of the same rule. */
export function joinEnds(rules: Rule[], scale: number, reach = 2.5): Rule[] {
  rules.sort((p, q) => p.a - q.a);
  const out: Rule[] = [];
  for (const r of rules) {
    let host: Rule | undefined;
    for (let i = out.length - 1; i >= 0 && !host; i--) {
      const o = out[i]!;
      if (r.a - o.b > reach * scale || r.a < o.a) continue;
      const short = Math.min(o.b - o.a, r.b - r.a) < 12 * scale;
      if (Math.abs(posAt(o, r.a) - posAt(r, r.a)) < (short ? 0.35 : 0.8) * scale && r.dark < o.dark * 2.2 && o.dark < r.dark * 2.2) host = o;
    }
    if (!host) { out.push({ ...r }); continue; }
    if (r.b <= host.b) continue;
    const la = host.b - host.a, lb = r.b - r.a;
    if (lb < 12 * scale && la > lb) {
      // Too short to say anything about the direction.
      host.at = posAt(host, (host.a + r.b) / 2);
      host.b = r.b;
      continue;
    }
    const from = posAt(host, host.a), to = posAt(r, r.b);
    host.slope = (to - from) / (r.b - host.a);
    host.thick = (host.thick * la + r.thick * lb) / (la + lb);
    host.dark = (host.dark * la + r.dark * lb) / (la + lb);
    host.b = r.b;
    host.at = (from + to) / 2;
  }
  return out;
}

/** The lean of the page, from its longest rules. */
export function pageSkew(rules: Rule[], scale: number): number {
  const long = rules.filter(r => r.b - r.a > 80 * scale).sort((p, q) => p.slope - q.slope);
  let total = 0;
  for (const r of long) total += r.b - r.a;
  let seen = 0;
  for (const r of long) if ((seen += r.b - r.a) >= total / 2) return r.slope;
  return 0;
}

/** A drawn rule is darker than the paper on both sides of it; the edge of a tinted area is not. */
export function isStep(r: Rule, lum: Uint8Array, W: number, H: number, scale: number): boolean {
  const n = Math.min(60, Math.ceil(r.b - r.a)), above: number[] = [], below: number[] = [], own: number[] = [];
  const half = r.thick / 2;
  for (let i = 0; i < n; i++) {
    const x = Math.min(W - 1, Math.max(0, Math.round(r.a + (r.b - r.a) * (i + 0.5) / n))), y = posAt(r, x);
    const at = (d: number) => lum[Math.min(H - 1, Math.max(0, Math.round(y + d))) * W + x]!;
    above.push(at(-half - 2 * scale));
    below.push(at(half + 2 * scale));
    own.push(Math.min(at(-half), at(0), at(half)));
  }
  // Looking past letters that stand on the rule or hang from it.
  const pick = (a: number[], q: number) => a.sort((s, t) => s - t)[Math.floor((a.length - 1) * q)]!;
  const up = pick(above, 0.7), down = pick(below, 0.7);
  return Math.min(up, down) - pick(own, 0.5) < Math.max(5, Math.abs(up - down) * 0.15);
}
