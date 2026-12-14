import { parseModelSpec, FEATURE_NAMES } from '@dexup/core';
import { describe, expect, it } from 'vitest';
import { calibrationTable, fitIsotonic, reliabilityAscii } from '../src/calibrate';

const xy = (c: { x: number[]; y: number[] }) => ({ x: c.x, y: c.y });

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
    expect(xy(c)).toEqual({ x: [0.4, 0.6], y: [0.5, 1] });
  });

  it('sorts by p and leaves monotone data unpooled', () => {
    expect(xy(fitIsotonic([0.3, 0.1, 0.2], [1, 0, 0]))).toEqual({ x: [0.1, 0.2, 0.3], y: [0, 0, 1] });
  });

  it('returns an empty map for no data', () => {
    expect(xy(fitIsotonic([], []))).toEqual({ x: [], y: [] });
  });
});

describe('fitIsotonic with minimum blocks, shrinkage and compression (production settings)', () => {
  /** n samples spread over `windows` window ids, p evenly in (0,1), y = 1 iff p > 0.5 (extreme tails). */
  function data(n: number, windows: number) {
    const p: number[] = [];
    const y: number[] = [];
    const w: string[] = [];
    for (let i = 0; i < n; i++) {
      p.push((i + 0.5) / n);
      y.push(p[i]! > 0.5 ? 1 : 0);
      w.push(`w${Math.floor((i * windows) / n)}`);
    }
    return { p, y, w };
  }

  it('every block holds ≥ minCount samples and ≥ minWindows distinct windows', () => {
    const { p, y, w } = data(5000, 400);
    const c = fitIsotonic(p, y, { minCount: 200, minWindows: 20, windows: w, shrink: true });
    expect(c.n.every((n) => n >= 200)).toBe(true);
    expect(c.windows.every((k) => k >= 20)).toBe(true);
  });

  it('the stricter of the two minimums wins (few windows → larger blocks)', () => {
    const { p, y, w } = data(5000, 50); // 100 samples per window: 20 windows need > 1900 samples
    const c = fitIsotonic(p, y, { minCount: 200, minWindows: 20, windows: w, shrink: true });
    expect(c.n.every((n) => n > 1900)).toBe(true);
    expect(c.windows.every((k) => k >= 20)).toBe(true);
  });

  it('shrinks block rates with (k+1)/(n+2), so the tails never reach 0 or 1', () => {
    const { p, y, w } = data(4000, 400);
    const c = fitIsotonic(p, y, { minCount: 200, minWindows: 20, windows: w, shrink: true });
    expect(c.y[0]).toBeGreaterThan(0);
    expect(c.y[c.y.length - 1]).toBeLessThan(1);
    expect(c.y[0]).toBeCloseTo(1 / (c.n[0]! + 2), 12); // all-0 block of n → 1/(n+2)
  });

  it('compresses runs of equal y to their first and last knot, staying monotone and valid', () => {
    const { p, y, w } = data(4000, 400);
    const c = fitIsotonic(p, y, { minCount: 200, minWindows: 20, windows: w, shrink: true });
    // two flat runs (all-0 and all-1 blocks) → at most 4 knots
    expect(c.x.length).toBeLessThanOrEqual(4);
    for (let i = 1; i < c.y.length; i++) {
      expect(c.y[i]!).toBeGreaterThanOrEqual(c.y[i - 1]!);
      expect(c.x[i]!).toBeGreaterThan(c.x[i - 1]!);
    }
    for (let i = 2; i < c.y.length; i++) expect(c.y[i] === c.y[i - 1] && c.y[i - 1] === c.y[i - 2]).toBe(false);
    expect(() => parseModelSpec({ version: 't', kind: '5m', featureNames: FEATURE_NAMES, weights: FEATURE_NAMES.map(() => 0), bias: 0, calib: { x: c.x, y: c.y } })).not.toThrow();
  });

  it('stays monotone on noisy data after shrinkage (pooling uses the shrunk rates)', () => {
    let s = 7;
    const r = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const p: number[] = [];
    const y: number[] = [];
    const w: string[] = [];
    for (let i = 0; i < 20000; i++) {
      p.push(r());
      y.push(r() < p[i]! ? 1 : 0);
      w.push(`w${i % 1500}`);
    }
    const c = fitIsotonic(p, y, { minCount: 200, minWindows: 20, windows: w, shrink: true });
    for (let i = 1; i < c.y.length; i++) expect(c.y[i]!).toBeGreaterThanOrEqual(c.y[i - 1]!);
    expect(c.y[0]).toBeLessThan(0.1);
    expect(c.y[c.y.length - 1]).toBeGreaterThan(0.9);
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
