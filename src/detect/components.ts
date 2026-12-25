/** Connected pieces of print, found by joining horizontal runs. */

export interface Piece { x0: number; y0: number; x1: number; y1: number; area: number }

/** `mask` holds 1 for print. Bounds are half-open, in pixels. */
export function components(mask: Uint8Array, W: number, H: number): Piece[] {
  let cap = 1 << 16;
  let rs = new Int32Array(cap), re = new Int32Array(cap), parent = new Int32Array(cap), row = new Int32Array(cap);
  const grow = () => {
    cap *= 2;
    const g = (a: Int32Array<ArrayBuffer>) => { const b = new Int32Array(cap); b.set(a); return b; };
    rs = g(rs); re = g(re); parent = g(parent); row = g(row);
  };
  const find = (i: number) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  let n = 0, prev = 0, prevEnd = 0;
  for (let y = 0; y < H; y++) {
    const o = y * W, first = n;
    let j = prev;
    for (let x = 0; x < W; x++) {
      if (!mask[o + x]) continue;
      const s = x;
      while (x < W && mask[o + x]) x++;
      if (n === cap) grow();
      rs[n] = s; re[n] = x; parent[n] = n; row[n] = y;
      // Join with every run of the previous row that touches, diagonals included.
      while (j < prevEnd && re[j]! < s) j++;
      for (let q = j; q < prevEnd && rs[q]! <= x; q++) {
        const p = find(q), r = find(n);
        if (p < r) parent[r] = p; else parent[p] = r;
      }
      n++;
    }
    prev = first; prevEnd = n;
  }
  const slot = new Int32Array(n).fill(-1), out: Piece[] = [];
  for (let i = 0; i < n; i++) {
    const r = find(i), y = row[i]!;
    if (slot[r]! < 0) {
      slot[r] = out.length;
      out.push({ x0: rs[i]!, y0: y, x1: re[i]!, y1: y + 1, area: re[i]! - rs[i]! });
      continue;
    }
    const p = out[slot[r]!]!;
    if (rs[i]! < p.x0) p.x0 = rs[i]!;
    if (re[i]! > p.x1) p.x1 = re[i]!;
    p.y1 = y + 1;
    p.area += re[i]! - rs[i]!;
  }
  return out;
}
