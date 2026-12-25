import { inkFrom, type Doc } from '../model.ts';
import type { ExportNote, ExportResult } from '../pdf/export.ts';
import type { Source } from '../pdf/source.ts';
import { canShare, saveFile, shareFile, type Outcome } from '../platform.ts';
import { store, type Details, type Signature } from '../store.ts';
import { rasterize } from '../text.ts';
import type { Point } from '../types.ts';
import { button, h, icon, s, sheet, toast } from './dom.ts';
import type { OpenFile } from './editor.ts';
import { inkSvg } from './paint.ts';

const INKS = [['#1d3fbf', 'Blue'], ['#000000', 'Black']] as const;

/* ---------- sign ---------- */

export type SignPick = (Signature & { color: string }) | { src: string; w: number; h: number; signature: boolean };

export async function signSheet(): Promise<SignPick | null> {
  let pick: SignPick | null = null;
  let color: string = await store.pref('signColor', INKS[0][0]);
  let saved = await store.signatures();
  let drawing = !saved.length;

  await sheet('Sign', close => {
    const root = h('div', { class: 'sign' });
    const photo = (label: string, signature: boolean) => h('label', { class: 'filebtn' }, icon('picture'), h('span', {}, label),
      h('input', { type: 'file', accept: 'image/*', onchange: async (e: Event) => {
        const f = (e.target as HTMLInputElement).files?.[0];
        if (!f) return;
        try { pick = { ...(await readPicture(f, signature)), signature }; close(); } catch { toast('That picture couldn’t be read.'); }
      } }));

    const list = () => {
      root.replaceChildren(
        h('div', { class: 'saved' }, saved.map((sig, i) => h('div', { class: 'sig' },
          h('button', { type: 'button', 'aria-label': `Use signature ${i + 1}`, style: `aspect-ratio:${sig.vw}/${sig.vh}`, onclick: () => { pick = { ...sig, color }; close(); } }, inkSvg(sig, color)),
          button(`Delete signature ${i + 1}`, 'trash', async () => { saved = saved.filter(x => x !== sig); await store.setSignatures(saved); if (saved.length) list(); else pad(); }, { class: 'plain' })))),
        inks(list),
        h('div', { class: 'actions' }, h('button', { type: 'button', class: 'second', onclick: pad }, 'Draw a new one'), photo('Add a picture', false)));
    };

    const inks = (again: () => void) => h('div', { class: 'row inks', role: 'group', 'aria-label': 'Ink colour' },
      INKS.map(([c, label]) => h('button', { type: 'button', class: 'swatch', style: `--c:${c}`, 'aria-label': label, 'aria-pressed': String(c === color), onclick: () => { color = c; void store.setPref('signColor', c); again(); } })));

    const strokes: Point[][] = [];
    const pad = () => {
      drawing = true;
      const svg = s('svg', { class: 'ink' });
      const line = h('div', { class: 'pad', 'aria-label': 'Draw your signature here' }, h('span', { class: 'hint' }, 'Sign with your finger'), svg);
      const use = h('button', { type: 'button', class: 'main', disabled: true, onclick: async () => {
        const item = inkFrom(strokes, 3.2, color);
        const sig: Signature = { strokes: item.strokes, vw: item.vw, vh: item.vh, width: item.width };
        await store.setSignatures([sig, ...saved].slice(0, 4));
        pick = { ...sig, color };
        close();
      } }, 'Use signature');
      const redraw = () => {
        svg.replaceChildren(...strokes.map(st => s('path', {
          d: st.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('') + (st.length < 2 ? 'h.01' : ''),
          fill: 'none', stroke: color, 'stroke-width': 3.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
        })));
        line.classList.toggle('used', strokes.length > 0);
        use.disabled = strokes.flat().length < 4;
      };
      const at = (e: PointerEvent) => { const b = svg.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
      let live = false;
      line.addEventListener('pointerdown', e => { if (!e.isPrimary) return; e.preventDefault(); line.setPointerCapture(e.pointerId); live = true; strokes.push([at(e)]); redraw(); });
      line.addEventListener('pointermove', e => {
        if (!live || !e.isPrimary) return;
        const st = strokes[strokes.length - 1];
        for (const c of e.getCoalescedEvents?.() ?? [e]) {
          const p = at(c), q = st[st.length - 1];
          if (Math.hypot(p.x - q.x, p.y - q.y) > 1.5) st.push(p);
        }
        redraw();
      });
      for (const t of ['pointerup', 'pointercancel']) line.addEventListener(t, () => { live = false; });
      root.replaceChildren(line, inks(pad),
        h('div', { class: 'actions' }, h('button', { type: 'button', class: 'second', onclick: () => { strokes.length = 0; redraw(); } }, 'Clear'), use),
        h('div', { class: 'links' }, photo('Use a photo of your signature', true), photo('Add a picture', false)));
      redraw();
    };
    if (drawing) pad(); else list();
    return [root];
  });
  return pick;
}

/** Read a picture, scaled down to a sensible size. For signatures, paper becomes transparent. */
export async function readPicture(f: File, signature: boolean): Promise<{ src: string; w: number; h: number }> {
  const img = await createImageBitmap(f);
  const k = Math.min(1, 1600 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.width * k));
  c.height = Math.max(1, Math.round(img.height * k));
  const g = c.getContext('2d', { willReadFrequently: signature })!;
  g.drawImage(img, 0, 0, c.width, c.height);
  img.close();
  if (!signature) {
    const png = f.type === 'image/png' || f.type === 'image/webp';
    return { src: c.toDataURL(png ? 'image/png' : 'image/jpeg', 0.88), w: c.width, h: c.height };
  }
  const d = g.getImageData(0, 0, c.width, c.height), p = d.data;
  const lum = (i: number) => 0.3 * p[i] + 0.59 * p[i + 1] + 0.11 * p[i + 2];
  // Compare each pixel with the paper around it, so that shadows don't count as ink.
  const n = 24, cw = c.width / n, ch = c.height / n, paper = new Float32Array(n * n);
  for (let y = 0; y < c.height; y += 2) for (let x = 0; x < c.width; x += 2) {
    const cell = Math.floor(y / ch) * n + Math.floor(x / cw);
    paper[cell] = Math.max(paper[cell], lum((y * c.width + x) * 4));
  }
  let x0 = c.width, y0 = c.height, x1 = 0, y1 = 0;
  for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
    const i = (y * c.width + x) * 4;
    const dark = 1 - lum(i) / Math.max(1, paper[Math.floor(y / ch) * n + Math.floor(x / cw)]);
    const a = Math.min(1, Math.max(0, (dark - 0.28) * 3.5));
    p[i + 3] = a * 255;
    if (a > 0.5) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  }
  if (x1 <= x0 || y1 <= y0) throw new Error('blank');
  g.putImageData(d, 0, 0);
  const out = document.createElement('canvas');
  out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
  out.getContext('2d')!.drawImage(c, -x0, -y0);
  return { src: out.toDataURL('image/png'), w: out.width, h: out.height };
}

/* ---------- my details ---------- */

export function detailsSheet(now: Details): Promise<void> {
  const labels = ['Name', 'Email', 'Phone', 'Address', 'Town', 'Postcode', 'Date of birth'];
  const kinds: Record<string, [string, string]> = {
    Name: ['name', 'text'], Email: ['email', 'email'], Phone: ['tel', 'tel'], Address: ['street-address', 'text'],
    Town: ['address-level2', 'text'], Postcode: ['postal-code', 'text'], 'Date of birth': ['bday', 'text'],
  };
  return sheet('My details', close => {
    const inputs = labels.map(l => h('input', { id: 'd-' + l.replace(/\W/g, ''), value: now[l] ?? '', autocomplete: kinds[l][0], type: kinds[l][1] }));
    return [h('form', { class: 'details', onsubmit: async (e: Event) => {
      e.preventDefault();
      await store.setDetails(Object.fromEntries(labels.map((l, i) => [l, inputs[i].value.trim()])));
      close();
    } },
    h('p', { class: 'fine' }, 'Fill these in once, then add them to any form with a tap.'),
    labels.map((l, i) => h('label', {}, h('span', {}, l), inputs[i])),
    h('button', { class: 'main' }, 'Keep these'))];
  });
}

/* ---------- pages ---------- */

export function pagesSheet(doc: Doc, source: Source, goTo: (i: number) => void): Promise<void> {
  const thumbs = new Map<string, HTMLCanvasElement>();
  const seen = new IntersectionObserver(es => {
    for (const e of es) {
      if (!e.isIntersecting) continue;
      seen.unobserve(e.target);
      const p = doc.page((e.target as HTMLElement).dataset.id!);
      if (p) void source.render(p.src, p.turn, e.target as HTMLCanvasElement, 320 / source.size(p.src, p.turn).w).done.catch(() => {});
    }
  });
  let off = () => {};
  const shown = sheet('Pages', close => {
    const grid = h('ol', { class: 'thumbs' });
    const draw = () => {
      const pages = doc.state.pages;
      grid.replaceChildren(...pages.map((p, i) => {
        const key = p.src + '/' + p.turn;
        const { w, h: hh } = source.size(p.src, p.turn);
        let c = thumbs.get(key);
        if (!c) { thumbs.set(key, (c = h('canvas', { width: 1, height: 1 }))); c.dataset.id = p.id; seen.observe(c); }
        c.style.aspectRatio = `${w}/${hh}`;
        return h('li', {},
          h('button', { type: 'button', class: 'thumb', 'aria-label': `Go to page ${i + 1}`, onclick: () => { close(); goTo(i); } }, c, h('span', {}, String(i + 1))),
          h('div', { class: 'row' },
            button(`Move page ${i + 1} earlier`, 'prev', () => doc.movePage(p.id, i - 1), { class: 'plain', disabled: i === 0 }),
            button(`Turn page ${i + 1}`, 'turn', () => doc.turnPage(p.id, hh), { class: 'plain' }),
            button(`Delete page ${i + 1}`, 'trash', () => { doc.deletePage(p.id); toast('Page deleted.', { label: 'Undo', run: () => doc.undo() }); }, { class: 'plain', disabled: pages.length < 2 }),
            button(`Move page ${i + 1} later`, 'next', () => doc.movePage(p.id, i + 1), { class: 'plain', disabled: i === pages.length - 1 })));
      }));
    };
    off = doc.onChange(draw);
    draw();
    return [grid];
  }, { wide: true });
  return shown.then(() => { off(); seen.disconnect(); });
}

/* ---------- save ---------- */

const NOTES: Record<ExportNote, string> = {
  'cover-only': 'Something you changed or erased is only covered up, because it’s part of a picture or can’t be taken out. Someone could still uncover it.',
  'flatten-failed': 'The form fields couldn’t be locked, so they can still be changed.',
  'field-failed': 'Some form fields couldn’t be filled in. Check the saved copy.',
};

export async function build(file: OpenFile, flatten: boolean): Promise<ExportResult> {
  const { exportPdf } = await import('../pdf/export.ts');
  const { state } = file.doc;
  const views = new Map<string, Awaited<ReturnType<Source['toView']>>>();
  for (const p of state.pages) views.set(`${p.src}/${p.turn}`, await file.source.toView(p.src, p.turn));
  return exportPdf(file.bytes, { state, toView: (i, turn) => views.get(`${i}/${turn}`)!, password: file.source.password || undefined, flatten, rasterize });
}

export async function saveSheet(file: OpenFile, rename: (name: string) => void): Promise<void> {
  const { fields: hasFields } = await file.source.formInfo();

  await sheet('Save a copy', close => {
    let result: ExportResult | null = null, turn = 0;
    const base = file.name.replace(/\.pdf$/i, '');
    const name = h('input', { id: 'save-name', value: base, autocomplete: 'off', enterKeyHint: 'done', onfocus: () => name.select() });
    const lock = h('input', { id: 'save-lock', type: 'checkbox', onchange: () => void prepare() });
    const status = h('p', { class: 'fine', role: 'status' });
    const fileName = () => (name.value.trim().replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/\.pdf$/i, '') || 'document') + '.pdf';
    const act = (label: string, ic: 'save' | 'share', cls: string, run: (b: Uint8Array<ArrayBuffer>, n: string) => Promise<Outcome>) =>
      h('button', { type: 'button', class: cls, disabled: true, onclick: async () => {
        if (!result) return;
        try {
          const n = fileName();
          const out = await run(result.bytes.slice(), n);
          if (out === 'cancelled') return;
          rename(n);
          close();
          toast(out === 'shared' ? 'Shared.' : `Saved ${n}`);
        } catch (e) { status.textContent = (e as Error).message || 'That didn’t work. Try again.'; }
      } }, icon(ic), h('span', {}, label));
    const buttons = [act('Save to this device', 'save', 'main', saveFile), canShare() ? act('Send or share', 'share', 'second', shareFile) : null].filter(b => b !== null);

    // Build at once, so that saving and sharing happen within the tap itself.
    const prepare = async () => {
      const mine = ++turn;
      result = null;
      buttons.forEach(b => { b.disabled = true; });
      status.textContent = 'Preparing…';
      try {
        const r = await build(file, lock.checked);
        if (mine !== turn) return;
        result = r;
        const kb = r.bytes.length / 1024;
        const notes = r.notes.map(x => NOTES[x]);
        status.replaceChildren(h('span', {}, kb < 1000 ? `${Math.max(1, Math.round(kb))} KB` : `${(kb / 1024).toFixed(1)} MB`), ...notes.map(t => h('span', { class: 'note' }, t)));
        buttons.forEach(b => { b.disabled = false; });
      } catch (e) {
        console.error(e);
        if (mine === turn) status.textContent = 'This PDF couldn’t be saved. Its file may be damaged.';
      }
    };
    void prepare();
    return [
      h('label', { class: 'filename' }, h('span', {}, 'File name'), h('div', {}, name, h('span', {}, '.pdf'))),
      ...(hasFields ? [h('label', { class: 'toggle' }, lock, h('span', {}, 'Lock the form, so that answers can’t be changed'))] : []),
      h('div', { class: 'actions' }, buttons),
      status,
    ];
  });
}
