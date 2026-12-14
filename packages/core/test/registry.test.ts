import { describe, it, expect } from 'vitest';
import { INDICATORS } from '../src/indicators/registry';
import type { FeatureContext } from '../src/indicators/context';
import { contextFor, makeBars, makeBook, scenario } from './fixtures';

const votes = (ctx: FeatureContext): Record<string, number> =>
  Object.fromEntries(INDICATORS.map((i) => [i.id, i.vote(ctx)]));
const SEEDS = [1, 2, 3];

describe('indicator registry', () => {
  it('has 31 indicators with unique ids and the group counts 12/8/8/3', () => {
    expect(INDICATORS).toHaveLength(31);
    expect(new Set(INDICATORS.map((i) => i.id)).size).toBe(31);
    const count = (g: string) => INDICATORS.filter((i) => i.group === g).length;
    expect([count('flow'), count('trend'), count('momentum'), count('vol')]).toEqual([12, 8, 8, 3]);
    expect(INDICATORS.filter((i) => i.group === 'flow').map((i) => i.id)).toEqual([
      'cvd30s', 'cvd1m', 'cvd3m', 'takerRatio', 'deltaZ', 'whaleImb', 'venueAgree', 'futSpotDiv',
      'volSpike', 'obvSlope', 'vwapDist', 'bookImb',
    ]);
    expect(INDICATORS.filter((i) => i.group === 'trend').map((i) => i.id)).toEqual([
      'emaCross', 'ema50Pos', 'macdHist', 'adxDmi', 'supertrend', 'ichimoku', 'psar', 'linreg',
    ]);
    expect(INDICATORS.filter((i) => i.group === 'momentum').map((i) => i.id)).toEqual([
      'rsi7', 'rsi14', 'stochRsi', 'stoch', 'cci', 'willr', 'roc', 'mfi',
    ]);
    expect(INDICATORS.filter((i) => i.group === 'vol').map((i) => i.id)).toEqual(['bbPctB', 'keltnerPos', 'donchianBreak']);
    for (const i of INDICATORS) {
      expect(i.label.length).toBeGreaterThan(0);
      expect(i.reasonUp.length).toBeGreaterThan(0);
      expect(i.reasonDown.length).toBeGreaterThan(0);
    }
  });

  it('every vote is within [-1,1] and finite', () => {
    for (const seed of SEEDS) {
      for (const dir of [1, -1, 0] as const) {
        for (const [id, v] of Object.entries(votes(scenario(dir, seed)))) {
          expect(Number.isFinite(v), `${id} dir=${dir} seed=${seed}`).toBe(true);
          expect(Math.abs(v), `${id} dir=${dir} seed=${seed}`).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it('uptrend fixture: ≥ 24 of 31 votes > 0', () => {
    for (const seed of SEEDS) {
      const v = votes(scenario(1, seed));
      const up = Object.values(v).filter((x) => x > 0).length;
      expect(up, `seed=${seed} ${JSON.stringify(v)}`).toBeGreaterThanOrEqual(24);
    }
  });

  it('downtrend fixture: ≥ 24 of 31 votes < 0', () => {
    for (const seed of SEEDS) {
      const v = votes(scenario(-1, seed));
      const down = Object.values(v).filter((x) => x < 0).length;
      expect(down, `seed=${seed} ${JSON.stringify(v)}`).toBeGreaterThanOrEqual(24);
    }
  });

  it('flow indicators read taker side', () => {
    const buy = votes(contextFor(makeBars({ n: 900, drift: 0, sigma: 0, buyShare: 0.9, seed: 5 }), null));
    expect(buy.cvd1m).toBeGreaterThan(0.5);
    expect(buy.takerRatio).toBeGreaterThan(0.5);
    const sell = votes(contextFor(makeBars({ n: 900, drift: 0, sigma: 0, buyShare: 0.1, seed: 5 }), null));
    expect(sell.cvd1m).toBeLessThan(-0.5);
    expect(sell.takerRatio).toBeLessThan(-0.5);
  });

  it('missing book → bookImb === 0', () => {
    const bars = makeBars({ n: 900, drift: 0, buyShare: 0.5, seed: 9 });
    expect(votes(contextFor(bars, null)).bookImb).toBe(0);
    expect(votes(contextFor(bars, makeBook(bars[bars.length - 1]!.c, 0.8, 9))).bookImb).toBeGreaterThan(0);
  });

  it('short history (warm-up) yields 0 rather than NaN', () => {
    const v = votes(contextFor(makeBars({ n: 20, drift: 1, buyShare: 0.7, seed: 4 }), null));
    for (const [id, x] of Object.entries(v)) expect(Number.isFinite(x), id).toBe(true);
    expect(v.ema50Pos).toBe(0);
    expect(v.macdHist).toBe(0);
  });
});
