/** Pixel-level groundwork: luminance, local contrast, noise. */

export interface GrayPage {
  /** Luminance 0-255, row-major. */
  data: Uint8Array;
  width: number;
  height: number;
  /** Pixels per point, normally 2. */
  scale: number;
}

export function toGray(rgba: Uint8ClampedArray, width: number, height: number, scale: number): GrayPage {
  const n = width * height, data = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const a = rgba[j + 3]!;
    const l = (rgba[j]! * 77 + rgba[j + 1]! * 151 + rgba[j + 2]! * 28) >> 8;
    // Transparent pixels are unpainted paper.
    data[i] = a === 255 ? l : 255 + (((l - 255) * a) / 255 | 0);
  }
  return { data, width, height, scale };
}

export interface Contrast {
  /** How much darker each pixel is than the brightest pixel close by. */
  c: Uint8Array;
  /** Page luminance, lightly smoothed when the scan is noisy. */
  lum: Uint8Array;
  /** Straight from a file rather than a scanner. */
  clean: boolean;
  /** Typical paper luminance. */
  paper: number;
  /** Contrast from which a pixel can belong to a faint rule. */
  faint: number;
  /** Contrast from which a pixel counts as print. */
  ink: number;
}

/**
 * Contrast against the brightest pixel within about 2pt, not against one paper
 * colour. That survives uneven lighting, and it has a useful side effect: the
 * edge of a tinted field shows up as a thin dark line on the tinted side, so
 * shaded boxes without an outline look just like outlined ones from here on.
 */
export function contrast(page: GrayPage): Contrast {
  const { width: W, height: H } = page;
  let lum = page.data;
  const noise = noiseLevel(lum, W, H);
  if (noise > 2) {
    lum = smooth(lum, W, H);
  }

  // Brightest neighbour, computed at half resolution to keep it cheap.
  const w = (W + 1) >> 1, h = (H + 1) >> 1;
  let a: Uint8Array = new Uint8Array(w * h), b: Uint8Array = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const r0 = y * 2 * W, r1 = Math.min(H - 1, y * 2 + 1) * W;
    for (let x = 0, o = y * w; x < w; x++, o++) {
      const i = x * 2, j = i + 1 < W ? i + 1 : i;
      let m = lum[r0 + i]!, v = lum[r0 + j]!;
      if (v > m) m = v;
      v = lum[r1 + i]!; if (v > m) m = v;
      v = lum[r1 + j]!; if (v > m) m = v;
      a[o] = m;
    }
  }
  const passes = Math.max(1, Math.round(page.scale));
  for (let k = 0; k < passes; k++) {
    max3(a, b, w, h);
    const t = a; a = b; b = t;
  }

  const c = new Uint8Array(W * H);
  for (let y = 0, i = 0; y < H; y++) {
    const r = (y >> 1) * w;
    for (let x = 0; x < W; x++, i++) c[i] = a[r + (x >> 1)]! - lum[i]!;
  }
  // Grain and JPEG blotches show in how far ordinary paper strays from the
  // brightest spot nearby. Steps between single pixels alone would miss blotches.
  const stray = median(c);
  return {
    c, lum, paper: paperLevel(lum), clean: noise === 0 && stray === 0,
    // Clean digital pages can be trusted down to very pale tints; on scans pale rules have a search of their own.
    faint: noise === 0 && stray === 0 ? 9 : Math.max(24, Math.min(50, 7 + stray * 2.2)),
    ink: Math.max(30, Math.min(80, 18 + stray * 3)),
  };
}

/** 3x3 maximum filter. */
function max3(src: Uint8Array, dst: Uint8Array, w: number, h: number): void {
  const row = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let p = src[o]!, q = p;
    for (let x = 0; x < w; x++) {
      const n = x + 1 < w ? src[o + x + 1]! : q;
      row[o + x] = p > q ? (p > n ? p : n) : (q > n ? q : n);
      p = q; q = n;
    }
  }
  for (let y = 0; y < h; y++) {
    const o = y * w, u = y > 0 ? o - w : o, d = y + 1 < h ? o + w : o;
    for (let x = 0; x < w; x++) {
      const p = row[u + x]!, q = row[o + x]!, n = row[d + x]!;
      dst[o + x] = p > q ? (p > n ? p : n) : (q > n ? q : n);
    }
  }
}

/** Binomial 3x3 blur. */
function smooth(src: Uint8Array, W: number, H: number): Uint8Array {
  const out = new Uint8Array(src);
  for (let y = 1; y < H - 1; y++) {
    const o = y * W;
    let l = src[o - W]! + 2 * src[o]! + src[o + W]!;
    let m = src[o - W + 1]! + 2 * src[o + 1]! + src[o + W + 1]!;
    for (let x = 1; x < W - 1; x++) {
      const i = o + x + 1, r = src[i - W]! + 2 * src[i]! + src[i + W]!;
      out[i - 1] = (l + 2 * m + r + 8) >> 4;
      l = m; m = r;
    }
  }
  return out;
}

function median(a: Uint8Array): number {
  const hist = new Uint32Array(256);
  let n = 0;
  for (let i = 0; i < a.length; i += 11, n++) hist[a[i]!]!++;
  for (let v = 0, seen = 0; v < 256; v++) if ((seen += hist[v]!) >= n / 2) return v;
  return 0;
}

/** Rough standard deviation of the paper grain: the median step between neighbouring pixels. */
function noiseLevel(lum: Uint8Array, W: number, H: number): number {
  const hist = new Uint32Array(256);
  let n = 0;
  for (let y = 3; y < H; y += 7) {
    for (let x = 1 + (y % 5), o = y * W; x + 1 < W; x += 5, n++) {
      const d = lum[o + x]! - lum[o + x + 1]!;
      hist[d < 0 ? -d : d]!++;
    }
  }
  let seen = 0;
  for (let v = 0; v < 256; v++) {
    const k = hist[v]!;
    // Interpolated, as the steps are whole numbers but the noise is not.
    if (seen + k >= n / 2) return Math.max(0, v - 0.5 + (n / 2 - seen) / k) / 0.95 * (v === 0 ? 0 : 1);
    seen += k;
  }
  return 0;
}

function paperLevel(lum: Uint8Array): number {
  const hist = new Uint32Array(256);
  let n = 0;
  for (let i = 0; i < lum.length; i += 13, n++) hist[lum[i]!]!++;
  for (let v = 255, seen = 0; v > 0; v--) {
    seen += hist[v]!;
    if (seen > n * 0.25) return v;
  }
  return 255;
}

/** Paper brightness by neighbourhood, so a badly lit corner is not mistaken for shading. */
export class Paper {
  private cols: number;
  private rows: number;
  private level: Uint8Array;
  private tile: number;
  constructor(k: Contrast, W: number, H: number, scale: number) {
    const tile = this.tile = Math.round(48 * scale);
    const cols = this.cols = Math.ceil(W / tile), rows = this.rows = Math.ceil(H / tile);
    const own = new Uint8Array(cols * rows), hist = new Uint32Array(256);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        hist.fill(0);
        let n = 0;
        for (let y = r * tile; y < Math.min(H, (r + 1) * tile); y += 5) {
          for (let x = c * tile; x < Math.min(W, (c + 1) * tile); x += 3, n++) hist[k.lum[y * W + x]!]!++;
        }
        let v = 255;
        for (let seen = 0; v > 0 && (seen += hist[v]!) < n * 0.2; v--);
        own[r * cols + c] = v;
      }
    }
    const level = this.level = new Uint8Array(cols * rows);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        let m = 0;
        for (let j = Math.max(0, r - 1); j <= Math.min(rows - 1, r + 1); j++) {
          for (let i = Math.max(0, c - 1); i <= Math.min(cols - 1, c + 1); i++) m = Math.max(m, own[j * cols + i]!);
        }
        level[r * cols + c] = m;
      }
    }
  }
  /** Position in pixels. */
  at(x: number, y: number): number {
    const c = Math.min(this.cols - 1, Math.max(0, (x / this.tile) | 0));
    const r = Math.min(this.rows - 1, Math.max(0, (y / this.tile) | 0));
    return this.level[r * this.cols + c]!;
  }
}
