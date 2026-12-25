import { store } from '../store.ts';
import { button, h, icon, s, toast } from './dom.ts';

interface Actions { file: (f: File) => void; recent: (id: string) => void; sample: () => void }

/** A carbon-copy form, signed: the thing this app is for. */
function picture(): SVGElement {
  const sheet = (x: number, y: number, fill: string, turn: number) => s('rect', { x, y, width: 190, height: 240, rx: 4, fill, transform: `rotate(${turn} ${x + 95} ${y + 120})` });
  const line = (x1: number, x2: number, y: number) => s('path', { d: `M${x1} ${y}H${x2}`, stroke: '#17181c', 'stroke-width': 2, 'stroke-dasharray': '0.1 6', 'stroke-linecap': 'round' });
  const label = (x: number, y: number, w: number) => s('rect', { x, y, width: w, height: 5, rx: 2.5, fill: '#17181c', opacity: 0.75 });
  const front = s('g', { transform: 'rotate(-5 160 140)' },
    s('rect', { x: 68, y: 26, width: 190, height: 240, rx: 4, fill: '#ffffff' }),
    s('rect', { x: 86, y: 46, width: 84, height: 9, rx: 4.5, fill: '#17181c' }),
    label(86, 82, 26), line(122, 240, 87), label(86, 106, 34), line(130, 240, 111),
    s('rect', { x: 86, y: 130, width: 14, height: 14, rx: 2, fill: 'none', stroke: '#17181c', 'stroke-width': 1.8 }),
    s('path', { d: 'M88 136l5 6 10-14', fill: 'none', stroke: '#1d3fbf', 'stroke-width': 3.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
    label(108, 135, 44),
    s('rect', { x: 166, y: 130, width: 14, height: 14, rx: 2, fill: 'none', stroke: '#17181c', 'stroke-width': 1.8 }), label(188, 135, 34),
    s('rect', { x: 84, y: 184, width: 158, height: 40, fill: '#ffd84a', opacity: 0.55 }),
    s('path', { d: 'M96 214c12-2 22-36 30-34 7 2-9 32 0 32 8 0 9-14 16-13 6 1 1 11 8 11 7 0 8-20 15-19 6 1-2 17 5 17 8 0 9-9 16-10 6 0 3 8 10 8 6 0 10-5 22-7', fill: 'none', stroke: '#1d3fbf', 'stroke-width': 3.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
    line(86, 240, 224), label(86, 234, 40));
  return s('svg', { viewBox: '0 0 320 290', class: 'picture', role: 'img', 'aria-label': 'A paper form with a signature on the dotted line' },
    sheet(92, 36, '#f7a8bd', 9), sheet(80, 30, '#fff3c4', 2), front);
}

export function homeScreen(act: Actions): { el: HTMLElement; refresh: () => Promise<void> } {
  const list = h('section', { class: 'recents' });
  const pick = h('input', { type: 'file', accept: 'application/pdf,.pdf', id: 'open-file', onchange: () => { const f = pick.files?.[0]; pick.value = ''; if (f) act.file(f); } });
  const el = h('section', { class: 'home' },
    h('header', { class: 'hero' },
      h('div', { class: 'words' }, h('h1', {}, 'Dotted'), h('p', {}, 'Fill in, fix and sign any PDF.'),
        h('label', { class: 'main big' }, icon('open'), h('span', {}, 'Open a PDF'), pick),
        h('button', { type: 'button', class: 'text', onclick: act.sample }, 'Try it on a sample form')),
      picture()),
    list);

  const refresh = async () => {
    const all = await store.recents();
    list.replaceChildren(...(all.length ? [
      h('h2', {}, 'Recent'),
      h('ul', {}, all.map(r => h('li', {},
        h('button', { type: 'button', class: 'file', onclick: () => act.recent(r.id) },
          r.thumb ? h('img', { src: r.thumb, alt: '' }) : h('span', { class: 'blankthumb' }),
          h('span', { class: 'about' }, h('b', {}, r.name), h('small', {}, [`${r.pages} ${r.pages === 1 ? 'page' : 'pages'}`, r.edited && 'edited', when(r.opened)].filter(Boolean).join(', ')))),
        button(`Remove ${r.name} from this list`, 'close', async () => { await store.forget(r.id); await refresh(); toast('Removed from the app. The original file is untouched.'); }, { class: 'plain' })))),
    ] : []));
  };
  return { el, refresh };
}

function when(t: number): string {
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 864e5);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
