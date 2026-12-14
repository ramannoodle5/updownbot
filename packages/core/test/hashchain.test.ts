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
});
