import {
  CSS_FONT, DOT_RADIUS, LINE, MARK_STROKES, MARK_WIDTH, layoutLines, smooth, type InkItem, type Item, type MarkShape,
} from '../model.ts';
import { inflate } from '../geometry.ts';
import { measurer } from '../text.ts';
import type { Rect } from '../types.ts';
import { h, s } from './dom.ts';
import { U } from './viewer.ts';

export const px = (points: number) => points * U + 'px';

export function place(el: HTMLElement, r: Rect, rot = 0) {
  el.style.left = px(r.x);
  el.style.top = px(r.y);
  el.style.width = px(r.w);
  el.style.height = px(r.h);
  el.style.transform = rot ? `rotate(${rot}deg)` : '';
}

export function pathOf(strokes: number[][]): string {
  return strokes.map(st => smooth(st).map(([c, ...v]) => c + v.map(n => +n.toFixed(2)).join(' ')).join('')).join('');
}

export function inkSvg(it: Pick<InkItem, 'strokes' | 'vw' | 'vh' | 'width'>, color: string): SVGElement {
  return s('svg', { viewBox: `0 0 ${it.vw} ${it.vh}`, preserveAspectRatio: 'none' },
    s('path', { d: pathOf(it.strokes), fill: 'none', stroke: color, 'stroke-width': it.width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
}

export function markSvg(mark: MarkShape, color: string): SVGElement {
  const svg = s('svg', { viewBox: '0 0 1 1' });
  if (mark === 'dot') svg.append(s('circle', { cx: 0.5, cy: 0.5, r: DOT_RADIUS, fill: color }));
  else svg.append(s('path', {
    d: MARK_STROKES[mark].map(p => p.reduce((d, v, i) => d + (i % 2 ? ' ' : i ? 'L' : 'M') + v, '')).join(''),
    fill: 'none', stroke: color, 'stroke-width': MARK_WIDTH, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
  }));
  return svg;
}

/** Build or refresh an item's element. An item being typed into keeps its text node untouched. */
export function paintItem(el: HTMLElement, it: Item, typing: boolean) {
  el.className = `item ${it.type}`;
  el.dataset.id = it.id;
  place(el, it, it.rot);
  switch (it.type) {
    case 'text': {
      const ink = (el.firstElementChild as HTMLElement) ?? el.appendChild(h('div', { class: 'ink' }));
      const st = ink.style;
      st.fontFamily = `${CSS_FONT[it.font]}, sans-serif`;
      st.fontSize = px(it.size);
      st.lineHeight = String(LINE);
      st.fontWeight = it.bold ? '700' : '400';
      st.fontStyle = it.italic ? 'italic' : '';
      st.color = it.color;
      st.transform = it.stretch && it.stretch !== 1 ? `scaleX(${it.stretch})` : '';
      const advance = it.cell ? measurer(it)('0') * it.size : 0;
      st.letterSpacing = it.cell ? px(it.cell - advance) : '';
      st.paddingLeft = it.cell ? px((it.cell - advance) / 2) : '';
      st.width = it.wrap ? px(it.w / (it.stretch ?? 1)) : '';
      st.whiteSpace = it.wrap && typing ? 'pre-wrap' : 'pre';
      const shown = it.wrap && !typing ? layoutLines(it, measurer(it)).join('\n') : it.text;
      if (!typing && ink.textContent !== shown) ink.textContent = shown;
      break;
    }
    case 'mark': el.replaceChildren(markSvg(it.mark, it.color)); break;
    case 'ink':
      el.replaceChildren(inkSvg(it, it.color));
      break;
    case 'image': el.replaceChildren(h('img', { src: it.src, alt: '', draggable: false })); break;
    case 'erase':
      if (it.picture) place(el, inflate(it, 1.1)); // its edge bleeds a little past its own box on screen
      el.style.background = it.color;
      break;
  }
}

/** The colour around an area: what should show where it was. */
export function colorAround(canvas: HTMLCanvasElement | null, scale: number, r: Rect): string {
  const t = 2.5;
  const strips = [{ x: r.x, y: r.y - t, w: r.w, h: t }, { x: r.x, y: r.y + r.h, w: r.w, h: t }, { x: r.x - t, y: r.y, w: t, h: r.h }, { x: r.x + r.w, y: r.y, w: t, h: r.h }];
  const seen = strips.map(st => colorsAt(canvas, scale, st).paper);
  return seen.reduce((a, b) => (seen.filter(c => c === b).length > seen.filter(c => c === a).length ? b : a));
}

/** The paper and ink colours of a piece of the page, read off its picture. */
export function colorsAt(canvas: HTMLCanvasElement | null, scale: number, r: Rect): { paper: string; ink: string } {
  const plain = { paper: '#ffffff', ink: '#000000' };
  if (!canvas) return plain;
  const x = Math.max(0, Math.floor(r.x * scale)), y = Math.max(0, Math.floor(r.y * scale));
  const w = Math.min(canvas.width - x, Math.ceil(r.w * scale)), hh = Math.min(canvas.height - y, Math.ceil(r.h * scale));
  if (w < 1 || hh < 1) return plain;
  let d: Uint8ClampedArray;
  try { d = canvas.getContext('2d')!.getImageData(x, y, w, hh).data; } catch { return plain; }
  // Paper is the most common colour, allowing for noise.
  const bins = new Map<number, [number, number, number, number]>();
  for (let i = 0; i < d.length; i += 4) {
    const k = ((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4);
    const b = bins.get(k) ?? [0, 0, 0, 0];
    b[0]++; b[1] += d[i]; b[2] += d[i + 1]; b[3] += d[i + 2];
    bins.set(k, b);
  }
  const mean = (b: number[]) => [b[1] / b[0], b[2] / b[0], b[3] / b[0]];
  const all = [...bins.values()];
  const paper = mean(all.reduce((a, b) => (b[0] > a[0] ? b : a)));
  // Ink is the colour furthest from it that isn't just a stray pixel.
  const need = Math.max(3, (w * hh) / 400);
  let ink = paper, far = 0;
  for (const b of all) {
    if (b[0] < need) continue;
    const c = mean(b), dist = Math.hypot(c[0] - paper[0], c[1] - paper[1], c[2] - paper[2]);
    if (dist > far) { far = dist; ink = c; }
  }
  const hex = (c: number[]) => '#' + c.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
  return { paper: hex(paper), ink: far > 40 ? hex(ink) : '#000000' };
}
