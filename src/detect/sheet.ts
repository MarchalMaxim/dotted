/**
 * The page boiled down to a grid of one square per point: where there is print,
 * where there are rules, and which rectangle each empty square belongs to.
 * Everything after this step works on the grid, which is small and quick.
 */
import type { Contrast, GrayPage } from './image.ts';
import { posAt, type Rule } from './rules.ts';

export const H_BAR = 1, V_BAR = 2;

export interface Region {
  id: number;
  x0: number; y0: number; x1: number; y1: number;
  area: number;
}

export class Sheet {
  readonly w: number;
  readonly h: number;
  /** 1 where there is print other than rules. */
  readonly print: Uint8Array;
  /** Bits H_BAR and V_BAR where there is a rule. */
  readonly bars: Uint8Array;
  /** Region number + 1, or 0 on a rule. */
  readonly label: Int32Array;
  regions: Region[] = [];
  private sums: Int32Array = new Int32Array(0);
  readonly page: GrayPage;
  readonly k: Contrast;

  constructor(page: GrayPage, k: Contrast) {
    this.page = page;
    this.k = k;
    this.w = Math.ceil(page.width / page.scale);
    this.h = Math.ceil(page.height / page.scale);
    const n = this.w * this.h;
    this.print = new Uint8Array(n);
    this.bars = new Uint8Array(n);
    this.label = new Int32Array(n);
  }

  /** Take over the print mask (pixels) once the rules have been wiped from it. */
  setPrint(mask: Uint8Array): void {
    const { width: W, height: H, scale } = this.page;
    const col = new Int32Array(W);
    for (let x = 0; x < W; x++) col[x] = Math.min(this.w - 1, (x / scale) | 0);
    for (let y = 0; y < H; y++) {
      const o = y * W, g = Math.min(this.h - 1, (y / scale) | 0) * this.w;
      for (let x = 0; x < W; x++) if (mask[o + x]) this.print[g + col[x]!] = 1;
    }
    const w = this.w + 1, s = this.sums = new Int32Array(w * (this.h + 1));
    for (let y = 0; y < this.h; y++) {
      let run = 0;
      for (let x = 0; x < this.w; x++) {
        run += this.print[y * this.w + x]!;
        s[(y + 1) * w + x + 1] = s[y * w + x + 1]! + run;
      }
    }
  }

  /** Number of printed squares in a rectangle given in points. */
  ink(x0: number, y0: number, x1: number, y1: number): number {
    const c = (v: number, hi: number) => v < 0 ? 0 : v > hi ? hi : Math.round(v);
    const a = c(x0, this.w), b = c(x1, this.w), t = c(y0, this.h), u = c(y1, this.h);
    if (b <= a || u <= t) return 0;
    const w = this.w + 1, s = this.sums;
    return s[u * w + b]! - s[t * w + b]! - s[u * w + a]! + s[t * w + a]!;
  }

  drawRule(r: Rule, bit: number): void {
    const { scale } = this.page, ext = 1.2 * scale;
    for (let g = Math.floor((r.a - ext) / scale); g <= (r.b + ext) / scale; g++) {
      const across = Math.floor(posAt(r, (g + 0.5) * scale) / scale);
      const [x, y] = bit === H_BAR ? [g, across] : [across, g];
      if (x >= 0 && y >= 0 && x < this.w && y < this.h) this.bars[y * this.w + x]! |= bit;
    }
  }

  /** Diagonal wall from (x0, y0) to (x1, y1). */
  drawCorner(x0: number, y0: number, x1: number, y1: number): void {
    const n = Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))) * 2;
    for (let i = 0; i <= n; i++) {
      const x = Math.floor(x0 + (x1 - x0) * i / n), y = Math.floor(y0 + (y1 - y0) * i / n);
      if (x >= 0 && y >= 0 && x < this.w && y < this.h) this.bars[y * this.w + x]! |= H_BAR | V_BAR;
    }
  }

  hasBar(x: number, y: number, bit: number, reach: number): boolean {
    for (let j = Math.max(0, y - reach); j <= Math.min(this.h - 1, y + reach); j++) {
      for (let i = Math.max(0, x - reach); i <= Math.min(this.w - 1, x + reach); i++) {
        if (this.bars[j * this.w + i]! & bit) return true;
      }
    }
    return false;
  }

  /** Label the areas between rules. Print is ignored, so a caption does not split its cell. */
  findRegions(): void {
    const { w, h, bars, label } = this;
    const parent: number[] = [0];
    const find = (i: number) => {
      while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
      return i;
    };
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        if (bars[i]) continue;
        const l = x > 0 ? label[i - 1]! : 0, u = y > 0 ? label[i - w]! : 0;
        if (!l && !u) { label[i] = parent.length; parent.push(parent.length); continue; }
        label[i] = l && u ? Math.min(l, u) : l || u;
        if (l && u && l !== u) {
          const p = find(l), q = find(u);
          if (p < q) parent[q] = p; else parent[p] = q;
        }
      }
    }
    const slot = new Int32Array(parent.length).fill(-1);
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        if (!label[i]) continue;
        const root = find(label[i]!);
        let id = slot[root]!;
        if (id < 0) {
          id = slot[root] = this.regions.length;
          this.regions.push({ id, x0: x, y0: y, x1: x + 1, y1: y + 1, area: 0 });
        }
        label[i] = id + 1;
        const r = this.regions[id]!;
        if (x < r.x0) r.x0 = x;
        if (x >= r.x1) r.x1 = x + 1;
        r.y1 = y + 1;
        r.area++;
      }
    }
  }

  regionAt(x: number, y: number): Region | undefined {
    x = Math.floor(x); y = Math.floor(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return undefined;
    return this.regions[this.label[y * this.w + x]! - 1];
  }

  /** Luminance of the ground in an area given in points: sampled, looking past print. */
  tone(x0: number, y0: number, x1: number, y1: number): number {
    const { width: W, height: H, scale } = this.page, lum = this.k.lum;
    const hist = new Uint16Array(256);
    let n = 0;
    const nx = Math.min(24, Math.max(3, (x1 - x0) | 0)), ny = Math.min(12, Math.max(3, (y1 - y0) | 0));
    for (let j = 0; j < ny; j++) {
      const y = Math.min(H - 1, Math.max(0, ((y0 + (y1 - y0) * (j + 0.5) / ny) * scale) | 0));
      for (let i = 0; i < nx; i++, n++) {
        const x = Math.min(W - 1, Math.max(0, ((x0 + (x1 - x0) * (i + 0.5) / nx) * scale) | 0));
        hist[lum[y * W + x]!]!++;
      }
    }
    for (let v = 0, seen = 0; v < 256; v++) if ((seen += hist[v]!) >= n * 0.72) return v;
    return 255;
  }
}
