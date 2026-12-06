// Tiny IndexedDB wrapper for the saved collection (images can be large for localStorage).
import type { Card, Comp } from './comps';

export interface SavedCard {
  id: string; created: string; card: Card; query: string;
  front?: string; back?: string; comps: Comp[]; estimate?: number;
}

const DB = 'autovalview', STORE = 'cards';

function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((res, rej) => {
    const req = fn(db.transaction(STORE, mode).objectStore(STORE));
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

export const putCard = (c: SavedCard) => tx('readwrite', (s) => s.put(c));
export const deleteCard = (id: string) => tx('readwrite', (s) => s.delete(id));
export const allCards = async () =>
  ((await tx('readonly', (s) => s.getAll())) as SavedCard[]).sort((a, b) => b.created.localeCompare(a.created));

const ls = (k: string, d = '') => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
export const settings = {
  get apiKey() { return ls('anthropicKey'); },
  set apiKey(v: string) { localStorage.setItem('anthropicKey', v); },
  get model() { return ls('model', 'claude-opus-5-5'); },
  set model(v: string) { localStorage.setItem('model', v); },
  get captureBack() { return ls('captureBack', '1') === '1'; },
  set captureBack(v: boolean) { localStorage.setItem('captureBack', v ? '1' : '0'); },
  get token() { return localStorage.getItem('scpToken') ?? ''; },
  set token(v: string) { localStorage.setItem('scpToken', v); },
  get method() { return (localStorage.getItem('valMethod') ?? 'median') as 'median' | 'trimmed' | 'recent'; },
  set method(v: 'median' | 'trimmed' | 'recent') { localStorage.setItem('valMethod', v); },
};
