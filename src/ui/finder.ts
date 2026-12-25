import { bodySize, detectBlanks, toGray, type GrayPage } from '../detect/index.ts';
import { overlap } from '../geometry.ts';
import type { PrintedLine, Source, Widget } from '../pdf/source.ts';
import type { Blank, Rect, Rot } from '../types.ts';

export interface Analysis {
  widgets: Widget[];
  lines: PrintedLine[];
  blanks: Blank[];
  pictures: Rect[];
  /** A picture that fills the page: a scan or a full-page photo. */
  backdrop?: Rect;
  gray: GrayPage | null;
  /** Typical size of the printed text. */
  body: number;
  /** The file brings its own fields, so guessed blanks are only used when tapped. */
  hasFields: boolean;
}

/** Works out where each page wants to be written on. Results are cached; pages are done one at a time. */
export class Finder {
  #done = new Map<string, Analysis>();
  #pending = new Map<string, Promise<Analysis>>();
  #tail: Promise<unknown> = Promise.resolve();
  #worker: Worker | null = null;
  #calls = new Map<number, (b: Blank[] | null) => void>();
  #n = 0;
  #grays: Analysis[] = [];

  constructor(private source: Source) {
    try {
      this.#worker = new Worker(new URL('./detect.worker.ts', import.meta.url), { type: 'module' });
      this.#worker.onmessage = e => { this.#calls.get(e.data.id)?.(e.data.blanks); this.#calls.delete(e.data.id); };
      this.#worker.onerror = () => { this.#worker = null; for (const f of this.#calls.values()) f(null); this.#calls.clear(); };
    } catch { this.#worker = null; }
  }
  destroy() { this.#worker?.terminate(); this.#worker = null; for (const f of this.#calls.values()) f(null); }

  get(src: number, turn: Rot) { return this.#done.get(`${src}/${turn}`); }

  request(src: number, turn: Rot): Promise<Analysis> {
    const key = `${src}/${turn}`;
    let p = this.#pending.get(key);
    if (!p) {
      p = this.#tail.then(() => this.#analyse(src, turn)).catch(() => EMPTY).then(a => { this.#done.set(key, a); return a; });
      this.#tail = p;
      this.#pending.set(key, p);
    }
    return p;
  }

  async #analyse(src: number, turn: Rot): Promise<Analysis> {
    const [widgets, lines] = await Promise.all([this.source.widgets(src, turn), this.source.lines(src, turn)]);
    const { w, h } = this.source.size(src, turn);
    const scale = Math.min(2, Math.sqrt(4_500_000 / (w * h)));
    const canvas = document.createElement('canvas');
    canvas.getContext('2d', { willReadFrequently: true });
    await this.source.render(src, turn, canvas, scale, { bare: true }).done;
    const found = await this.source.pictures(src, turn);
    const { width, height } = canvas;
    const img = canvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, width, height);
    canvas.width = canvas.height = 0;
    const gray = toGray(img.data, width, height, scale);
    const fillable = widgets.filter(f => !f.readOnly);
    const blanks = (await this.#detect(gray, lines))
      .filter(b => !fillable.some(f => overlap(f.rect, b.rect) > 0.2 * Math.min(f.rect.w * f.rect.h, b.rect.w * b.rect.h)));
    const full = (r: Rect) => r.w * r.h > 0.85 * (width / scale) * (height / scale);
    // Shadows and other effects are pictures too, but nobody sees them as such.
    const pictures = found.filter(r => !full(r) && varied(gray, r));
    const a: Analysis = { widgets, lines, blanks, pictures, backdrop: found.find(full), gray, body: bodySize(lines), hasFields: fillable.length >= 3 };
    // Page pictures are only needed near the current page.
    this.#grays.push(a);
    if (this.#grays.length > 4) this.#grays.shift()!.gray = null;
    return a;
  }

  async #detect(gray: GrayPage, lines: PrintedLine[]): Promise<Blank[]> {
    const texts = lines.map(({ x, y, w, h, str, size }) => ({ x, y, w, h, str, size }));
    if (this.#worker) {
      const id = ++this.#n;
      const found = await new Promise<Blank[] | null>(resolve => {
        this.#calls.set(id, resolve);
        this.#worker!.postMessage({ id, page: gray, texts });
      });
      if (found) return found;
    }
    return detectBlanks(gray, texts);
  }
}
/** Whether there is anything to see in an area. */
function varied({ data, width, height, scale: k }: GrayPage, r: Rect): boolean {
  let low = 255, high = 0;
  const step = Math.max(1, Math.floor(Math.min(r.w, r.h) * k / 40));
  for (let y = Math.max(0, Math.floor(r.y * k)); y < Math.min(height, (r.y + r.h) * k); y += step)
    for (let x = Math.max(0, Math.floor(r.x * k)); x < Math.min(width, (r.x + r.w) * k); x += step) {
      const v = data[y * width + x];
      if (v < low) low = v;
      if (v > high) high = v;
    }
  return high - low > 24 || high < 225;
}
const EMPTY: Analysis = { widgets: [], lines: [], blanks: [], pictures: [], gray: null, body: 11, hasFields: false };
