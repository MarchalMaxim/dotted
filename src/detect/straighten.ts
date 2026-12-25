/** Crooked scans are turned upright first, and what is found is turned back. */
import type { Blank, TextBox } from '../types.ts';
import type { GrayPage } from './image.ts';

/** Turn the page so that a rule with this slope becomes level. */
export function straighten(page: GrayPage, slope: number): GrayPage {
  const { data: src, width: W, height: H, scale } = page, data = new Uint8Array(W * H).fill(255);
  const len = Math.hypot(1, slope), cos = 1 / len, sin = slope / len;
  // Fixed-point bilinear sampling, 8 bits of fraction.
  const du = Math.round(cos * 65536), dv = Math.round(sin * 65536);
  for (let y = 0, i = 0; y < H; y++) {
    let u = Math.round((-W / 2 * cos - (y - H / 2) * sin + W / 2) * 65536);
    let v = Math.round((-W / 2 * sin + (y - H / 2) * cos + H / 2) * 65536);
    for (let x = 0; x < W; x++, i++, u += du, v += dv) {
      let p = u >> 16, q = v >> 16;
      // Repeat the edge, so that no false border appears in the corners.
      p = p < 0 ? 0 : p > W - 2 ? W - 2 : p;
      q = q < 0 ? 0 : q > H - 2 ? H - 2 : q;
      const s = (u >> 8) & 255, t = (v >> 8) & 255, j = q * W + p;
      const a = src[j]! * (256 - s) + src[j + 1]! * s, b = src[j + W]! * (256 - s) + src[j + W + 1]! * s;
      data[i] = (a * (256 - t) + b * t) >> 16;
    }
  }
  return { data, width: W, height: H, scale };
}

/** Moves points between the crooked and the upright page, in points. */
function turn(page: GrayPage, slope: number) {
  const len = Math.hypot(1, slope), cos = 1 / len, sin = slope / len;
  const cx = page.width / page.scale / 2, cy = page.height / page.scale / 2;
  return (x: number, y: number) => ({ x: cos * (x - cx) - sin * (y - cy) + cx, y: sin * (x - cx) + cos * (y - cy) + cy });
}

export function textsUpright(texts: TextBox[], page: GrayPage, slope: number): TextBox[] {
  const to = turn(page, -slope);
  return texts.map(t => {
    const p = to(t.x + t.w / 2, t.y + t.h / 2);
    return { ...t, x: p.x - t.w / 2, y: p.y - t.h / 2 };
  });
}

/** Blanks stay level boxes, so they are placed to fit best where the writing starts. */
export function blankBack(b: Blank, page: GrayPage, slope: number): Blank {
  const { x, y, w, h } = b.rect, ax = Math.min(w / 2, 40), p = turn(page, slope)(x + ax, y + h / 2);
  const dx = p.x - x - ax, dy = p.y - y - h / 2;
  return {
    ...b, rect: { x: x + dx, y: y + dy, w, h },
    ...(b.baseline === undefined ? {} : { baseline: b.baseline + dy }),
    ...(b.cells ? { cells: b.cells.map(c => c + dx) } : {}),
  };
}
