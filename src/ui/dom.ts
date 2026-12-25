type Child = Node | string | false | null | undefined;
type Props = Record<string, unknown>;

/** Create an element. Strings become text nodes, never markup. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...kids: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === 'style') el.style.cssText = String(v);
    else if (k in el && !k.startsWith('aria') && k !== 'list' && k !== 'role') (el as unknown as Props)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  el.append(...kids.flat().filter((c): c is Node | string => c != null && c !== false));
  return el;
}

const SVG = 'http://www.w3.org/2000/svg';
export function s(tag: string, attrs: Record<string, string | number> = {}, ...kids: Node[]): SVGElement {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  el.append(...kids);
  return el;
}

/** One 24px line-icon set, drawn for this app. */
const ICONS = {
  back: 'M15 5l-7 7 7 7',
  prev: 'M15 6l-6 6 6 6',
  next: 'M9 6l6 6-6 6',
  up: 'M6 15l6-6 6 6',
  down: 'M6 9l6 6 6-6',
  undo: 'M8 5L4 9l4 4M4 9h10a6 6 0 010 12h-3',
  redo: 'M16 5l4 4-4 4M20 9H10a6 6 0 000 12h3',
  fill: 'M4 19h16M7 14V5h10v9M12 5v9M10 14h4',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
  erase: 'M9 20H5l-2-2 11-12 6 6-8 8zM9 11l6 6M12 20h9',
  sign: 'M3 17c3 0 5-12 8-12 2.500 0-3 11 0 11 2 0 2-4 4-4 1.500 0 .5 3 2.500 3 1.500 0 2-1 3.500-1M3 21h18',
  draw: 'M4 20c3-6 1-9 5-9s1 6 5 6 2-9 6-13',
  marker: 'M8 14l7-9 5 4-7 9-5 .5zM8 14l-3 5h5l2.500-1.500M4 22h16',
  pages: 'M8 3h8l4 4v10H8zM4 7v14h12M16 3v4h4',
  tick: 'M5 13l5 5L19 6',
  cross: 'M6 6l12 12M18 6L6 18',
  dot: 'M12 12h.01',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  turn: 'M20 5v5h-5M20 10a8 8 0 10.5 5',
  smaller: 'M4 19L9 7l5 12M6 15h6M17 12h5',
  bigger: 'M2 19L8 5l6 14M4.500 14h7M16 12h6M19 9v6',
  picture: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9h.01',
  save: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  share: 'M12 15V4M8 8l4-4 4 4M5 12v8h14v-8',
  open: 'M4 19V5h6l2 3h8v11z',
  close: 'M6 6l12 12M18 6L6 18',
  person: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c0-4 4-6 8-6s8 2 8 6',
  move: 'M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3',
  blanks: 'M4 6h16v8H4zM4 19h16',
  resize: 'M20 9v11H9M20 20L10 10',
} as const;
export type IconName = keyof typeof ICONS;

export function icon(name: IconName): SVGElement {
  return s('svg', { viewBox: '0 0 24 24', class: 'icon', 'aria-hidden': 'true' },
    s('path', { d: ICONS[name], ...(name === 'dot' ? { 'stroke-width': 9 } : {}) }));
}

export function button(label: string, ic: IconName | null, onclick: () => void, extra: Props = {}): HTMLButtonElement {
  const { text, ...props } = extra;
  return h('button', { type: 'button', 'aria-label': label, title: label, onclick, ...props }, ic && icon(ic), text ? h('span', {}, String(text)) : null);
}

/* ---------- toast ---------- */

let hide = 0;
export function toast(message: string, action?: { label: string; run: () => void }) {
  let el = document.getElementById('toast');
  if (!el) document.body.append((el = h('div', { id: 'toast', role: 'status' })));
  el.replaceChildren(h('span', {}, message));
  if (action) el.append(h('button', { type: 'button', onclick: () => { el.classList.remove('on'); action.run(); } }, action.label));
  el.classList.add('on');
  clearTimeout(hide);
  hide = window.setTimeout(() => el.classList.remove('on'), action ? 7000 : 3800);
}

/* ---------- bottom sheet ---------- */

let current: { el: HTMLDialogElement; close: () => void } | null = null;

/** Show a sheet. Resolves when it closes. */
export function sheet(title: string, body: (close: () => void) => Node[], opts: { wide?: boolean } = {}): Promise<void> {
  current?.close();
  return new Promise(resolve => {
    const close = () => { if (el.open) el.close(); };
    const el = h('dialog', { class: 'sheet' + (opts.wide ? ' wide' : ''), 'aria-label': title });
    el.append(h('header', {}, h('h2', {}, title), button('Close', 'close', close, { class: 'plain' })), h('div', { class: 'body' }, body(close)));
    el.addEventListener('click', e => { if (e.target === el) close(); });
    el.addEventListener('close', () => { if (current?.el === el) current = null; el.remove(); resolve(); });
    document.body.append(el);
    current = { el, close };
    el.showModal();
  });
}
export const closeSheet = () => { if (!current) return false; current.close(); return true; };
