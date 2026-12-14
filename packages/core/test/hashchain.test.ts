import { describe, it, expect } from 'vitest';
import { dayHash, canonicalJSON } from '../src/node';

const rows = [
  { id: 'b', dir: 'UP', p: 0.7 },
  { id: 'a', dir: 'DOWN', p: 0.6 },
];

describe('dayHash', () => {
  it('deterministic hex sha256', () => {
    expect(dayHash('', rows)).toBe(dayHash('', rows));
    expect(dayHash('', rows)).toMatch(/^[0-9a-f]{64}$/);
  });
  it('changes on field change, row removal, prevHash change', () => {
    const h = dayHash('x', rows);
    expect(dayHash('x', [rows[0]!, { ...rows[1]!, p: 0.61 }])).not.toBe(h);
    expect(dayHash('x', [rows[0]!])).not.toBe(h);
    expect(dayHash('y', rows)).not.toBe(h);
  });
  it('key and row order do not matter', () => {
    const h = dayHash('x', rows);
    expect(dayHash('x', [{ p: 0.6, dir: 'DOWN', id: 'a' }, { p: 0.7, id: 'b', dir: 'UP' }])).toBe(h);
  });
  it('throws without string id', () => {
    expect(() => dayHash('', [{ p: 1 }])).toThrow();
    expect(() => dayHash('', [{ id: 3 }])).toThrow();
  });
  it('canonicalJSON sorts recursively, drops undefined, keeps arrays', () => {
    expect(canonicalJSON({ b: [3, { z: 1, a: undefined, y: 2 }], a: 1 })).toBe('{"a":1,"b":[3,{"y":2,"z":1}]}');
  });
  it('Date is canonicalized as its ISO string', () => {
    const d = new Date('2026-12-13T10:00:00.000Z');
    expect(canonicalJSON({ t: d })).toBe('{"t":"2026-12-13T10:00:00.000Z"}');
    expect(dayHash('', [{ id: 'a', t: d }])).toBe(dayHash('', [{ id: 'a', t: d.toISOString() }]));
  });
  it('rows differing only in a Date hash differently', () => {
    const a = dayHash('', [{ id: 'a', t: new Date('2026-12-13T10:00:00Z') }]);
    const b = dayHash('', [{ id: 'a', t: new Date('2026-12-13T10:00:01Z') }]);
    expect(a).not.toBe(b);
  });
  it('honors toJSON', () => {
    expect(canonicalJSON({ x: { toJSON: () => 'v' } })).toBe('{"x":"v"}');
  });
  it('throws on unsupported values', () => {
    expect(() => canonicalJSON({ m: new Map() })).toThrow();
    expect(() => canonicalJSON({ s: new Set([1]) })).toThrow();
    expect(() => canonicalJSON({ c: new (class X { a = 1 })() })).toThrow();
    expect(() => canonicalJSON({ n: NaN })).toThrow();
    expect(() => canonicalJSON({ n: Infinity })).toThrow();
    expect(() => canonicalJSON({ n: -Infinity })).toThrow();
    expect(() => canonicalJSON(undefined)).toThrow();
    expect(() => canonicalJSON([1, undefined])).toThrow();
    expect(() => canonicalJSON({ f: () => 1 })).toThrow();
    expect(() => canonicalJSON({ s: Symbol('x') })).toThrow();
    expect(() => canonicalJSON({ d: new Date('nope') })).toThrow();
  });
  it('throws on duplicate ids', () => {
    expect(() => dayHash('', [{ id: 'a' }, { id: 'a' }])).toThrow();
  });
});
