import { BASE, CSS_FONT, LINE, layoutLines, resizeFrom, type TextItem } from './model.ts';

type Face = Pick<TextItem, 'font' | 'bold' | 'italic'>;
const REF = 100;
let ctx: CanvasRenderingContext2D | null = null;

export const cssFont = (f: Face, px: number) => `${f.italic ? 'italic ' : ''}${f.bold ? '700' : '400'} ${px}px ${CSS_FONT[f.font]}, sans-serif`;

/** Fonts load on first use; text measured before that would have the wrong width. */
export const loadFace = (f: Face) => document.fonts.load(cssFont(f, REF), 'a').catch(() => []);

/** Width in ems. */
export function measurer(f: Face): (s: string) => number {
  ctx ??= document.createElement('canvas').getContext('2d')!;
  const font = cssFont(f, REF);
  return s => {
    ctx!.font = font;
    // Kerning off, since the saved file doesn't kern either.
    ctx!.fontKerning = 'none';
    return ctx!.measureText(s).width / REF;
  };
}

/** How far a character's ink starts from its origin, in ems. */
export function bearing(f: Face, c: string): number {
  measurer(f)('');
  return -ctx!.measureText(c).actualBoundingBoxLeft / REF;
}

/** Set the box to what the text needs, keeping its top-left corner. */
export function fitBox(it: TextItem): TextItem {
  const m = measurer(it);
  if (it.cell) return resizeFrom(it, Math.max(1, it.text.length) * it.cell, LINE * it.size);
  const lines = layoutLines(it, m);
  const w = it.wrap ? it.w : Math.max(0.3, ...lines.map(l => m(l))) * it.size * (it.wrap ? 1 : it.stretch ?? 1);
  return resizeFrom(it, w, Math.max(1, lines.length) * LINE * it.size);
}

/** Text the standard PDF fonts can't hold, drawn as a picture that covers the item's box. */
export async function rasterize(it: TextItem): Promise<Uint8Array> {
  await loadFace(it);
  const scale = Math.min(6, 4000 / Math.max(it.w, it.h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(it.w * scale));
  c.height = Math.max(1, Math.ceil(it.h * scale));
  const g = c.getContext('2d')!;
  g.scale(c.width / it.w, c.height / it.h);
  g.font = cssFont(it, it.size);
  g.fontKerning = 'none';
  g.fillStyle = it.color;
  if (it.cell) {
    g.textAlign = 'center';
    [...it.text].forEach((ch, i) => g.fillText(ch, (i + 0.5) * it.cell!, BASE[it.font] * it.size));
  } else {
    layoutLines(it, measurer(it)).forEach((l, i) => {
      g.save();
      g.translate(0, (BASE[it.font] + i * LINE) * it.size);
      g.scale(it.stretch ?? 1, 1);
      g.fillText(l, 0, 0);
      g.restore();
    });
  }
  const blob = await new Promise<Blob | null>(r => c.toBlob(r, 'image/png'));
  c.width = c.height = 0;
  if (!blob) throw new Error('Out of memory');
  return new Uint8Array(await blob.arrayBuffer());
}
