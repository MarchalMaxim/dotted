import type { DocState, InkItem } from './model.ts';

/** Saved files, edits and settings, in IndexedDB. All calls survive storage being unavailable. */
export interface Recent { id: string; name: string; opened: number; pages: number; thumb: string; edited: boolean }
export interface Details { [label: string]: string }
export type Signature = Pick<InkItem, 'strokes' | 'vw' | 'vh' | 'width'>;

const open = new Promise<IDBDatabase | null>(resolve => {
  try {
    const r = indexedDB.open('dotted', 1);
    r.onupgradeneeded = () => { for (const s of ['recent', 'bytes', 'edits', 'kv']) r.result.createObjectStore(s); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = r.onblocked = () => resolve(null);
  } catch { resolve(null); }
});

async function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  const db = await open;
  if (!db) return undefined;
  return new Promise(resolve => {
    try {
      const r = fn(db.transaction(store, mode).objectStore(store));
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => resolve(undefined);
    } catch { resolve(undefined); }
  });
}
const get = <T>(store: string, key: string) => run<T>(store, 'readonly', s => s.get(key) as IDBRequest<T>);
const put = (store: string, key: string, value: unknown) => run(store, 'readwrite', s => s.put(value, key));
const del = (store: string, key: string) => run(store, 'readwrite', s => s.delete(key));

const KEEP = 12;

export const store = {
  async recents(): Promise<Recent[]> {
    const all = (await run<Recent[]>('recent', 'readonly', s => s.getAll())) ?? [];
    return all.sort((a, b) => b.opened - a.opened);
  },
  async addFile(r: Recent, bytes: Uint8Array) {
    await put('bytes', r.id, bytes);
    await put('recent', r.id, r);
    for (const old of (await store.recents()).slice(KEEP)) await store.forget(old.id);
  },
  touch: (r: Recent) => put('recent', r.id, r),
  bytes: (id: string) => get<Uint8Array<ArrayBuffer>>('bytes', id),
  edits: (id: string) => get<DocState>('edits', id),
  saveEdits: (id: string, s: DocState) => put('edits', id, s),
  async forget(id: string) { await Promise.all(['recent', 'bytes', 'edits'].map(s => del(s, id))); },
  signatures: async () => (await get<Signature[]>('kv', 'signatures')) ?? [],
  setSignatures: (s: Signature[]) => put('kv', 'signatures', s),
  details: async () => (await get<Details>('kv', 'details')) ?? {},
  setDetails: (d: Details) => put('kv', 'details', d),
  pref: async <T>(key: string, fallback: T) => (await get<T>('kv', 'pref:' + key)) ?? fallback,
  setPref: (key: string, value: unknown) => put('kv', 'pref:' + key, value),
};
