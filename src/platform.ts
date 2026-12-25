/**
 * Getting files in and out differs by where the app runs: the Android shell, a
 * page hosted on claude.ai, or an ordinary browser or home-screen web app.
 */
interface NativeBridge {
  version(): string;
  takeIncoming(): string;
  beginFile(name: string): string;
  writeChunk(token: string, base64: string): void;
  endFile(token: string, action: 'save' | 'share'): void;
  setBars?(dark: boolean): void;
  setBarColor?(hex: string): void;
  haptic?(): void;
}
interface Downloads { save(req: { filename: string; data: Blob }): Promise<{ status: string }> }
declare global {
  interface Window {
    DottedNative?: NativeBridge;
    claude?: { use(name: string): Promise<unknown> };
    dottedBack?: () => boolean;
  }
}

export type Outcome = 'saved' | 'shared' | 'cancelled';

const native = window.DottedNative;
export const isNative = !!native;
/** Hosted inside a claude.ai page: no service worker, share sheet or plain downloads. */
export const isHosted = !native && !!window.claude;
const downloads: Promise<Downloads | null> = isHosted
  ? window.claude!.use('downloads').then(d => d as Downloads | null, () => null)
  : Promise.resolve(null);

const PDF = 'application/pdf';

export function canShare(): boolean {
  if (native) return true;
  if (isHosted) return false;
  try {
    return !!navigator.canShare?.({ files: [new File([new Uint8Array(1)], 'a.pdf', { type: PDF })] });
  } catch { return false; }
}

export async function saveFile(bytes: Uint8Array<ArrayBuffer>, name: string): Promise<Outcome> {
  if (native) return sendNative(bytes, name, 'save');
  const blob = new Blob([bytes], { type: PDF });
  if (isHosted) {
    const d = await downloads;
    if (!d) throw new Error('This view can’t save files. Open the page in your phone’s browser and try again.');
    try {
      await d.save({ filename: name, data: blob });
      return 'saved';
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === 'declined') return 'cancelled';
      if (code === 'rate_limited') throw new Error('A save is already waiting for your answer.');
      throw new Error('This view can’t save files. Open the page in your phone’s browser and try again.');
    }
  }
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return 'saved';
}

export async function shareFile(bytes: Uint8Array<ArrayBuffer>, name: string): Promise<Outcome> {
  if (native) return sendNative(bytes, name, 'share');
  try {
    await navigator.share({ files: [new File([bytes], name, { type: PDF })] });
    return 'shared';
  } catch (e) {
    if ((e as Error).name === 'AbortError') return 'cancelled';
    throw e;
  }
}

function sendNative(bytes: Uint8Array, name: string, action: 'save' | 'share'): Promise<Outcome> {
  const token = native!.beginFile(name);
  if (!token) return Promise.reject(new Error('Couldn’t write the file.'));
  const step = 3 * 128 * 1024; // a multiple of 3, so chunks concatenate cleanly
  for (let i = 0; i < bytes.length; i += step) {
    let s = '';
    const part = bytes.subarray(i, i + step);
    for (let j = 0; j < part.length; j += 8192) s += String.fromCharCode(...part.subarray(j, j + 8192));
    native!.writeChunk(token, btoa(s));
  }
  return new Promise((resolve, reject) => {
    const done = (e: Event) => {
      const d = (e as CustomEvent<{ token: string; status: string; message?: string }>).detail;
      if (d.token !== token) return;
      window.removeEventListener('dotted-file-result', done);
      if (d.status === 'failed') reject(new Error(d.message || 'Couldn’t write the file.'));
      else resolve(d.status as Outcome);
    };
    window.addEventListener('dotted-file-result', done);
    native!.endFile(token, action);
  });
}

/** Files handed to the app by "Open with", the share sheet or a desktop file association. */
export function onIncoming(open: (bytes: Uint8Array<ArrayBuffer>, name: string) => void) {
  if (native) {
    const take = async () => {
      const raw = native.takeIncoming();
      if (!raw) return;
      const { id, name } = JSON.parse(raw) as { id: string; name: string };
      const res = await fetch('/__incoming/' + encodeURIComponent(id));
      if (res.ok) open(new Uint8Array(await res.arrayBuffer()), name);
    };
    window.addEventListener('dotted-incoming', take);
    void take();
  }
  const lq = (window as { launchQueue?: { setConsumer(fn: (p: { files: { getFile(): Promise<File> }[] }) => void): void } }).launchQueue;
  lq?.setConsumer(async p => {
    const f = await p.files[0]?.getFile();
    if (f) open(new Uint8Array(await f.arrayBuffer()), f.name);
  });
}

export function setBarColor(hex: string, dark: boolean) {
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', hex);
  native?.setBarColor?.(hex);
  native?.setBars?.(dark);
}
export function tick() {
  if (native?.haptic) native.haptic();
  else navigator.vibrate?.(8);
}
