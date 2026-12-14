import { describe, expect, it } from 'vitest';
import { bootstrapMean, fmtRate, quantiles, wilson } from '../src/stats';

describe('wilson', () => {
  it('matches the textbook 95% interval', () => {
    const [lo, hi] = wilson(50, 100);
    expect(lo).toBeCloseTo(0.4038, 3);
    expect(hi).toBeCloseTo(0.5962, 3);
    const [a, b] = wilson(0, 10);
    expect(a).toBe(0);
    expect(b).toBeCloseTo(0.2775, 3);
  });
  it('is [NaN, NaN] with no data', () => {
    expect(wilson(0, 0).every(Number.isNaN)).toBe(true);
  });
  it('formats a rate with its interval', () => {
    expect(fmtRate(50, 100)).toBe('50.0% (40.4–59.6%)');
    expect(fmtRate(0, 0)).toBe('–');
  });
});

describe('bootstrapMean', () => {
  it('gives a seeded, reproducible 90% interval around the mean', () => {
    const v = Array.from({ length: 200 }, (_, i) => (i % 2 ? 1 : -1));
    const a = bootstrapMean(v, 1000, 0.9, 1);
    expect(a).toEqual(bootstrapMean(v, 1000, 0.9, 1));
    expect(a[0]).toBeLessThan(0);
    expect(a[1]).toBeGreaterThan(0);
    expect(a[1] - a[0]).toBeGreaterThan(0.15);
    expect(a[1] - a[0]).toBeLessThan(0.35); // ≈ 2·1.645·1/√200 = 0.23
  });
  it('is [NaN, NaN] with no data', () => {
    expect(bootstrapMean([], 1000, 0.9, 1).every(Number.isNaN)).toBe(true);
  });
});

describe('quantiles', () => {
  it('returns the nearest-rank quantiles', () => {
    expect(quantiles([5, 1, 3, 2, 4], [0, 0.5, 1])).toEqual([1, 3, 5]);
    expect(quantiles([], [0.5])).toEqual([NaN]);
  });
});
