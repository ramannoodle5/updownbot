import { createHash } from 'node:crypto';

/** JSON with object keys sorted recursively; arrays keep order; undefined props dropped. */
export function canonicalJSON(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map((v) => canonicalJSON(v === undefined ? null : v)).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    const parts = Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + canonicalJSON(o[k]));
    return '{' + parts.join(',') + '}';
  }
  return JSON.stringify(value);
}

export function dayHash(prevHash: string, rows: object[]): string {
  const ids = rows.map((r) => {
    const id = (r as { id?: unknown }).id;
    if (typeof id !== 'string') throw new Error('dayHash: every row needs a string id');
    return id;
  });
  const order = rows.map((_, i) => i).sort((a, b) => (ids[a]! < ids[b]! ? -1 : ids[a]! > ids[b]! ? 1 : 0));
  const sorted = order.map((i) => rows[i]!);
  return createHash('sha256')
    .update(prevHash + '\n' + canonicalJSON(sorted))
    .digest('hex');
}
