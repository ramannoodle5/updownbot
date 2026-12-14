'use client';

import { useMemo, useSyncExternalStore } from 'react';

/**
 * A localStorage value as React state, without setState in an effect: the server (and the first
 * hydration pass) render `parse(null)`, then the stored value. Writes made with `writeStored` and
 * other tabs' writes ('storage' events) re-render every reader.
 */
const listeners = new Set<() => void>();
/** Values whose write failed (private mode, storage full): they last for this tab only. */
const memory = new Map<string, string>();

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  window.addEventListener('storage', cb);
  return () => {
    listeners.delete(cb);
    window.removeEventListener('storage', cb);
  };
}

function readRaw(key: string): string | null {
  if (memory.has(key)) return memory.get(key)!;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Stores `raw` under `key` (ignored when storage is unavailable) and tells this tab's readers. */
export function writeStored(key: string, raw: string): void {
  try {
    window.localStorage.setItem(key, raw);
    memory.delete(key);
  } catch {
    memory.set(key, raw);
  }
  for (const l of listeners) l();
}

export function useStored<T>(key: string, parse: (raw: string | null) => T): T {
  // The snapshot is the raw string (stable between reads), parsed once per change.
  const raw = useSyncExternalStore(subscribe, () => readRaw(key), () => null);
  return useMemo(() => parse(raw), [raw, parse]);
}

const noSubscribe = () => () => {};

/** A browser-only fact (e.g. "push is supported"): `serverValue` on the server and during hydration. */
export function useClientValue<T>(read: () => T, serverValue: T): T {
  return useSyncExternalStore(noSubscribe, read, () => serverValue);
}
