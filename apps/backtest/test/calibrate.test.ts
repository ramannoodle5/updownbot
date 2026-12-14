import { parseModelSpec, FEATURE_NAMES } from '@dexup/core';
import { describe, expect, it } from 'vitest';
import { calibrationTable, fitIsotonic, reliabilityAscii } from '../src/calibrate';

describe('fitIsotonic', () => {
  it('output is monotonic non-decreasing', () => {
    let s = 42;
    const r = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const p: number[] = [];
    const y: number[] = [];
    for (let i = 0; i < 3000; i++) {
      const pi = r();
      p.push(pi);
      y.push(r() < pi ? 1 : 0);
    }
    const c = fitIsotonic(p, y);
    expect(c.x.length).toBeGreaterThan(1);
    expect(c.x.length).toBe(c.y.length);
    for (let i = 1; i < c.y.length; i++) {
      expect(c.y[i]!).toBeGreaterThanOrEqual(c.y[i - 1]!);
      expect(c.x[i]!).toBeGreaterThan(c.x[i - 1]!); // strictly increasing, as parseModelSpec requires
    }
    expect(() => parseModelSpec({ version: 't', kind: '5m', featureNames: FEATURE_NAMES, weights: FEATURE_NAMES.map(() => 0), bias: 0, calib: c })).not.toThrow();
  });

  it('pools adjacent violators to their weighted mean', () => {
    // sorted by p: labels 1,0 violate → pooled to 0.5; then 1
    const c = fitIsotonic([0.1, 0.2, 0.3], [1, 0, 1]);
    expect(c.y).toEqual([0.5, 1]);
    expect(c.x[0]).toBeCloseTo(0.15);
    expect(c.x[1]).toBeCloseTo(0.3);
  });

  it('treats equal p values as one block', () => {
    const c = fitIsotonic([0.4, 0.4, 0.6, 0.6], [0, 1, 1, 1]);
    expect(c).toEqual({ x: [0.4, 0.6], y: [0.5, 1] });
  });

  it('sorts by p and leaves monotone data unpooled', () => {
    expect(fitIsotonic([0.3, 0.1, 0.2], [1, 0, 0])).toEqual({ x: [0.1, 0.2, 0.3], y: [0, 0, 1] });
  });

  it('returns an empty map for no data', () => {
    expect(fitIsotonic([], [])).toEqual({ x: [], y: [] });
  });
});

describe('calibrationTable', () => {
  it('splits predictions into equal-count quantile bins with mean p and hit rate', () => {
    const p = [0.9, 0.1, 0.2, 0.8, 0.3, 0.7, 0.4, 0.6, 0.5, 0.55];
    const y = [1, 0, 0, 1, 0, 1, 1, 0, 1, 1];
    const t = calibrationTable(p, y, 5);
    expect(t.map((r) => r.n)).toEqual([2, 2, 2, 2, 2]);
    expect(t.map((r) => r.hitRate)).toEqual([0, 0.5, 1, 0.5, 1]);
    expect(t[0]!.meanP).toBeCloseTo(0.15);
    expect(t[2]!.meanP).toBeCloseTo(0.525);
    expect(t[4]).toMatchObject({ lo: 0.8, hi: 0.9 });
    const plot = reliabilityAscii(t);
    expect(plot.split('\n').length).toBeGreaterThan(5);
    expect(plot).toContain('0.525');
  });
});
