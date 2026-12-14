import { describe, expect, it } from 'vitest';
import config from '../src/config';
import { avgFill, takerFee, worthIt } from '../src/market';

describe('takerFee', () => {
  it('follows 0.05 * p * (1 - p)', () => {
    expect(takerFee(0.5)).toBeCloseTo(0.0125, 10);
    expect(takerFee(0.05)).toBeCloseTo(0.002375, 10);
  });
});

describe('takerFee none', () => {
  it('is zero when the fee model is none', () => {
    const saved = config.feeModel;
    config.feeModel = { kind: 'none' };
    try {
      expect(takerFee(0.5)).toBe(0);
    } finally {
      config.feeModel = saved;
    }
  });
});

describe('worthIt', () => {
  it('passes with a big edge', () => {
    const r = worthIt(0.7, 0.55, () => 0);
    expect(r.edge).toBeCloseTo(0.15, 10);
    expect(r.maxPrice).toBeCloseTo(0.66, 10);
    expect(r.pass).toBe(true);
  });
  it('fails with a thin edge', () => {
    expect(worthIt(0.6, 0.58, () => 0).pass).toBe(false);
  });
  it('passes exactly at minEdge', () => {
    expect(worthIt(0.6, 0.56, () => 0).pass).toBe(true);
  });
  it('never passes when the ask is above config.maxAsk (0.85), and caps maxPrice at maxAsk', () => {
    expect(config.maxAsk).toBe(0.85);
    expect(worthIt(0.98, 0.85, () => 0).pass).toBe(true);
    const r = worthIt(0.98, 0.86, () => 0);
    expect(r.edge).toBeCloseTo(0.12, 10);
    expect(r.pass).toBe(false);
    expect(r.maxPrice).toBe(0.85);
    expect(worthIt(0.7, 0.55, () => 0).maxPrice).toBeCloseTo(0.66, 10); // below the cap: unchanged
  });
  it('subtracts the default taker fee', () => {
    const r = worthIt(0.7, 0.5);
    expect(r.edge).toBeCloseTo(0.7 - 0.5 - 0.0125, 10);
    expect(r.maxPrice).toBeCloseTo(0.7 - 0.0125 - 0.04, 10);
  });
});

describe('avgFill', () => {
  it('walks the ask book', () => {
    const r = avgFill([[0.5, 100], [0.52, 1000]], 100)!;
    expect(r.shares).toBeCloseTo(100 + 50 / 0.52, 4);
    expect(r.avgPrice).toBeCloseTo(100 / r.shares, 10);
    expect(r.avgPrice).toBeCloseTo(0.5098, 4);
  });
  it('sorts defensively', () => {
    const r = avgFill([[0.52, 1000], [0.5, 100]], 100)!;
    expect(r.avgPrice).toBeCloseTo(0.5098, 4);
  });
  it('returns null when depth is too thin', () => {
    expect(avgFill([[0.5, 10]], 100)).toBeNull();
  });
});
