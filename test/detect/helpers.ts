import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { GrayPage } from '../../src/detect/index.ts';
import type { Blank, Rect, TextBox } from '../../src/types.ts';

export interface Truth { kind: Blank['kind']; rect: Rect; cells?: number }
export interface Fixture { name: string; page: GrayPage; texts: TextBox[]; blanks: Truth[] }

const DIR = new URL('../fixtures/detect/', import.meta.url);

export const names = () => readdirSync(DIR).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5));

export function load(name: string): Fixture {
  const raw = gunzipSync(readFileSync(new URL(`${name}.pgm.gz`, DIR)));
  const { texts, blanks } = JSON.parse(readFileSync(new URL(`${name}.json`, DIR), 'utf8'));
  return { name, page: readPgm(raw), texts, blanks };
}

/** Binary greymap at 144 dpi: "P5 <width> <height> 255" and then the bytes. */
export function readPgm(raw: Uint8Array): GrayPage {
  const words: string[] = [];
  let i = 0;
  while (words.length < 4) {
    let s = '';
    while (raw[i]! > 32) s += String.fromCharCode(raw[i++]!);
    i++;
    words.push(s);
  }
  const width = Number(words[1]), height = Number(words[2]);
  return { data: new Uint8Array(raw.subarray(i, i + width * height)), width, height, scale: 2 };
}

/** Small repeatable random numbers. */
function randoms(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface ScanOptions { degrees: number; blur: number; noise: number; jpeg: number; shade: number; seed: number }

/** What a cheap scanner or a phone makes of a clean page. The text layer is lost. */
export function scan(f: Fixture, o: ScanOptions): Fixture {
  const { data: src, width: W, height: H, scale } = f.page;
  const a = o.degrees * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a), cx = W / 2, cy = H / 2;
  let img: Float32Array = new Float32Array(W * H);
  for (let y = 0, i = 0; y < H; y++) {
    for (let x = 0; x < W; x++, i++) {
      // Turn around the middle of the page, bilinear.
      const u = cos * (x - cx) + sin * (y - cy) + cx, v = -sin * (x - cx) + cos * (y - cy) + cy;
      const p = Math.floor(u), q = Math.floor(v);
      if (p < 0 || q < 0 || p >= W - 1 || q >= H - 1) { img[i] = 255; continue; }
      const s = u - p, t = v - q, j = q * W + p;
      img[i] = (src[j]! * (1 - s) + src[j + 1]! * s) * (1 - t) + (src[j + W]! * (1 - s) + src[j + W + 1]! * s) * t;
    }
  }
  img = blur(img, W, H, o.blur);
  const rnd = randoms(o.seed);
  for (let y = 0, i = 0; y < H; y++) {
    for (let x = 0; x < W; x++, i++) {
      // Print is never quite black, paper never quite white, and one corner lies in shadow.
      const light = 1 - o.shade * (x / W * 0.6 + y / H * 0.4) ** 1.5;
      const n = (rnd() + rnd() + rnd() + rnd() - 2) * 1.73 * o.noise;
      img[i] = (30 + img[i]! * 0.85) * light + n;
    }
  }
  if (o.jpeg) img = jpeg(img, W, H, o.jpeg);
  const data = new Uint8Array(W * H);
  for (let i = 0; i < data.length; i++) data[i] = Math.max(0, Math.min(255, Math.round(img[i]!)));
  const blanks = f.blanks.map(b => {
    // Follow the point where one would start to write.
    const { x, y, w, h } = b.rect, ax = Math.min(w / 2, 40), px = (x + ax) * scale - cx, py = (y + h / 2) * scale - cy;
    return { ...b, rect: { x: (cos * px - sin * py + cx) / scale - ax, y: (sin * px + cos * py + cy) / scale - h / 2, w, h } };
  });
  return { name: f.name, page: { data, width: W, height: H, scale }, texts: [], blanks };
}

function blur(img: Float32Array, W: number, H: number, sigma: number) {
  if (!sigma) return img;
  const r = Math.ceil(sigma * 2.5), k = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)));
  const sum = k.reduce((p, q) => p + q), tmp = new Float32Array(W * H), out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let s = 0;
    for (let d = -r; d <= r; d++) s += k[d + r]! * img[y * W + Math.max(0, Math.min(W - 1, x + d))]!;
    tmp[y * W + x] = s / sum;
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let s = 0;
    for (let d = -r; d <= r; d++) s += k[d + r]! * tmp[Math.max(0, Math.min(H - 1, y + d)) * W + x]!;
    out[y * W + x] = s / sum;
  }
  return out;
}

/** The damage JPEG does: 8x8 cosine transform with coarser steps for finer detail. */
function jpeg(img: Float32Array, W: number, H: number, strength: number) {
  const C = new Float32Array(64), out = Float32Array.from(img), t = new Float32Array(64), q = new Float32Array(64);
  for (let u = 0; u < 8; u++) for (let x = 0; x < 8; x++) C[u * 8 + x] = (u ? 0.5 : Math.SQRT1_2 / 2) * Math.cos((2 * x + 1) * u * Math.PI / 16);
  for (let by = 0; by + 8 <= H; by += 8) for (let bx = 0; bx + 8 <= W; bx += 8) {
    for (let v = 0; v < 8; v++) for (let u = 0; u < 8; u++) {
      let s = 0;
      for (let x = 0; x < 8; x++) s += C[u * 8 + x]! * img[(by + v) * W + bx + x]!;
      t[v * 8 + u] = s;
    }
    for (let u = 0; u < 8; u++) for (let v = 0; v < 8; v++) {
      let s = 0;
      for (let y = 0; y < 8; y++) s += C[v * 8 + y]! * t[y * 8 + u]!;
      const step = strength * (1 + u + v);
      q[v * 8 + u] = Math.round(s / step) * step;
    }
    for (let u = 0; u < 8; u++) for (let y = 0; y < 8; y++) {
      let s = 0;
      for (let v = 0; v < 8; v++) s += C[v * 8 + y]! * q[v * 8 + u]!;
      t[y * 8 + u] = s;
    }
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      let s = 0;
      for (let u = 0; u < 8; u++) s += C[u * 8 + x]! * t[y * 8 + u]!;
      out[(by + y) * W + bx + x] = s;
    }
  }
  return out;
}

/**
 * A finding counts when it spans the same stretch of the page (at least 60% of
 * the joint width) at the same height and is of the right sort.
 */
export function matches(t: Truth, b: Blank): boolean {
  const p = t.rect, q = b.rect;
  const ix = Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x), iy = Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y);
  const joint = Math.max(p.x + p.w, q.x + q.w) - Math.min(p.x, q.x);
  if (ix < joint * 0.6 || iy < Math.min(p.h, q.h) * 0.5) return false;
  const writing = (k: string) => k === 'line' || k === 'box';
  return t.kind === b.kind ? !t.cells || b.cells?.length === t.cells + 1 : writing(t.kind) && writing(b.kind);
}

export interface Score { truth: number; found: number; hit: number; missed: Truth[]; extra: Blank[] }

export function score(truth: Truth[], found: Blank[]): Score {
  const left = [...found], missed: Truth[] = [];
  for (const t of truth) {
    const i = left.findIndex(b => matches(t, b));
    if (i < 0) missed.push(t); else left.splice(i, 1);
  }
  return { truth: truth.length, found: found.length, hit: truth.length - missed.length, missed, extra: left };
}
