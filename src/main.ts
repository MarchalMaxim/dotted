import './fonts.css';
import './styles.css';
import { Doc, uid, type DocState } from './model.ts';
import { isHosted, isNative, onIncoming, setBarColor } from './platform.ts';
import { store, type Recent } from './store.ts';
import { closeSheet, h, sheet, toast } from './ui/dom.ts';
import type { Editor } from './ui/editor.ts';
import { homeScreen } from './ui/home.ts';

const app = document.getElementById('app')!;
const home = homeScreen({
  file: async f => open(new Uint8Array(await f.arrayBuffer()), f.name),
  recent: id => void reopen(id),
  sample: async () => {
    const { samplePdf } = await import('./sample.ts');
    await open(await samplePdf(), 'Sample form.pdf');
  },
});
/** Android may end the app in the background, which also ends its session storage. */
const memory = { get s() { return isNative ? localStorage : sessionStorage; }, getItem(k: string) { return this.s.getItem(k); }, setItem(k: string, v: string) { this.s.setItem(k, v); }, removeItem(k: string) { this.s.removeItem(k); } };
let editor: Editor | null = null;
let busy = false;
interface Known { id: string; edits?: DocState }
let waiting: { bytes: Uint8Array<ArrayBuffer>; name: string; known?: Known } | null = null;

function bars() {
  const css = getComputedStyle(document.documentElement);
  const color = css.getPropertyValue(editor ? '--panel' : '--canary').trim();
  setBarColor(color, !!editor && matchMedia('(prefers-color-scheme: dark)').matches);
}

function goHome() {
  editor?.destroy();
  editor = null;
  remember(null);
  app.replaceChildren(home.el);
  document.title = 'Dotted';
  void home.refresh();
  bars();
}

/** Ask for the password of a protected file. Null if the reader gives up. */
async function askPassword(again: boolean): Promise<string | null> {
  let answer: string | null = null;
  await sheet('This PDF needs a password', close => {
    const input = h('input', { type: 'password', id: 'pdf-password', autocomplete: 'off', 'aria-label': 'Password' });
    setTimeout(() => input.focus(), 50);
    return [h('form', { class: 'details', onsubmit: (e: Event) => { e.preventDefault(); answer = input.value; close(); } },
      again && h('p', { class: 'fine' }, 'That password didn’t work. Try again.'), input, h('button', { class: 'main' }, 'Open'))];
  });
  return answer;
}

async function open(bytes: Uint8Array<ArrayBuffer>, name: string, known?: Known) {
  if (busy) { waiting = { bytes, name, known }; return; }
  busy = true;
  app.classList.add('busy');
  try {
    const [{ Source, WrongPassword }, { Editor }] = await Promise.all([import('./pdf/source.ts'), import('./ui/editor.ts')]);
    let source, password = '';
    for (let tries = 0; ; tries++) {
      try { source = await Source.open(bytes, password); break; } catch (e) {
        if (!(e instanceof WrongPassword)) throw e;
        const answer = await askPassword(tries > 0);
        if (answer === null) return;
        password = answer;
      }
    }
    const fresh: DocState = { pages: Array.from({ length: source.pdf.numPages }, (_, src) => ({ id: 'p' + src, src, turn: 0, items: [] })), fields: {} };
    const usable = known?.edits?.pages?.length && known.edits.pages.every(p => p.src < source.pdf.numPages);
    const doc = new Doc(usable ? known!.edits! : fresh);
    const id = known?.id ?? uid();
    editor?.destroy();
    editor = new Editor({ id, name: /\.pdf$/i.test(name) ? name : name + '.pdf', bytes, source, doc }, goHome);
    app.replaceChildren(editor.el);
    editor.start();
    document.title = name;
    remember(id);
    bars();
    const mine = editor;

    // Keep a copy, so that closing the app loses nothing.
    const recent: Recent = { id, name, opened: Date.now(), pages: source.pdf.numPages, thumb: '', edited: doc.state !== fresh };
    const canvas = document.createElement('canvas');
    void source.render(0, 0, canvas, 120 / source.sizes[0].w).done
      .then(() => { recent.thumb = canvas.toDataURL('image/jpeg', 0.8); }, () => {})
      .then(async () => { if (known) await store.touch(recent); else await store.addFile(recent, bytes); });
    let timer = 0;
    const flush = () => {
      clearTimeout(timer);
      timer = 0;
      recent.edited = true;
      recent.name = mine.file.name;
      void store.saveEdits(id, doc.state);
      void store.touch(recent);
    };
    doc.onChange(() => { clearTimeout(timer); timer = window.setTimeout(flush, 400); });
    addEventListener('pagehide', () => { if (timer) flush(); });
    document.addEventListener('visibilitychange', () => { if (timer && document.hidden) flush(); });

    if ((await source.formInfo()).signed) toast('This PDF is digitally signed. Changing it will make that signature invalid in the copy.');
  } catch (e) {
    console.error(e);
    toast('That file couldn’t be opened. It may be damaged, or not a PDF.');
    if (!editor) goHome();
  } finally {
    busy = false;
    app.classList.remove('busy');
    // A file that arrived meanwhile, for example from "Open with" during start-up.
    const next = waiting;
    waiting = null;
    if (next) void open(next.bytes, next.name, next.known);
  }
}

async function reopen(id: string) {
  const [r, bytes, edits] = await Promise.all([store.recents().then(l => l.find(x => x.id === id)), store.bytes(id), store.edits(id)]);
  if (!r || !bytes) { toast('That file is no longer kept here. Open it again from your files.'); await store.forget(id); void home.refresh(); return; }
  await open(bytes, r.name, { id, edits });
}

/** Which file was open, so that a reload or a tab that was put to sleep comes back to it. */
function remember(id: string | null) {
  try { if (id) memory.setItem('open', id); else memory.removeItem('open'); } catch { /* private mode */ }
}

window.dottedBack = () => {
  if (closeSheet()) return true;
  if (!editor) return false;
  if (!editor.back()) goHome();
  return true;
};

// The keyboard covers a web page rather than shrinking it on iOS, so follow the visible part ourselves.
const vv = window.visualViewport;
if (vv && window === window.top && !isNative) {
  const fit = () => {
    document.documentElement.style.setProperty('--app-h', vv.height + 'px');
    document.documentElement.style.setProperty('--app-top', vv.offsetTop + 'px');
  };
  vv.addEventListener('resize', fit);
  vv.addEventListener('scroll', fit);
  fit();
}

document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', async e => {
  e.preventDefault();
  const f = e.dataTransfer?.files[0];
  if (f) void open(new Uint8Array(await f.arrayBuffer()), f.name);
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', bars);

let last: string | null = null;
try { last = memory.getItem('open'); } catch { /* private mode */ }
goHome();
if (last) void reopen(last);
onIncoming((bytes, name) => void open(bytes, name));

if (import.meta.env.PROD && !isHosted && !isNative && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('./sw.js').catch(() => {});
}
