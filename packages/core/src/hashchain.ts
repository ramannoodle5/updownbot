import { createHash } from 'node:crypto';

/**
 * JSON with object keys sorted recursively; arrays keep order; undefined object
 * properties are dropped. Dates become ISO strings, toJSON is honored. Throws on
 * anything that cannot be fingerprinted faithfully (NaN/Infinity, undefined or
 * function/symbol/bigint values, Map/Set/class instances without toJSON).
 */
export function canonicalJSON(value: unknown): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return JSON.stringify(value);
    case 'number':
      if (!Number.isFinite(value)) throw new Error('canonicalJSON: non-finite number');
      return JSON.stringify(value);
    case 'object':
      break;
    default:
      throw new Error(`canonicalJSON: unsupported ${typeof value} value`);
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new Error('canonicalJSON: invalid Date');
    return JSON.stringify(value.toISOString());
  }
  const withJson = value as { toJSON?: unknown };
  if (typeof withJson.toJSON === 'function') return canonicalJSON((withJson.toJSON as () => unknown)());
  if (Array.isArray(value)) return '[' + value.map((v) => canonicalJSON(v)).join(',') + ']';
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new Error('canonicalJSON: non-plain object');
  const o = value as Record<string, unknown>;
  const parts = Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => JSON.stringify(k) + ':' + canonicalJSON(o[k]));
  return '{' + parts.join(',') + '}';
}

export function dayHash(prevHash: string, rows: object[]): string {
  const ids = rows.map((r) => {
    const id = (r as { id?: unknown }).id;
    if (typeof id !== 'string') throw new Error('dayHash: every row needs a string id');
    return id;
  });
  if (new Set(ids).size !== ids.length) throw new Error('dayHash: duplicate row id');
  const order = rows.map((_, i) => i).sort((a, b) => (ids[a]! < ids[b]! ? -1 : ids[a]! > ids[b]! ? 1 : 0));
  const sorted = order.map((i) => rows[i]!);
  return createHash('sha256')
    .update(prevHash + '\n' + canonicalJSON(sorted))
    .digest('hex');
}
