import { describe, it, expect } from 'vitest';
import { INDICATORS } from '../src/indicators/registry';
import { buildContext } from '../src/indicators/context';
import type { FeatureContext } from '../src/indicators/context';
import type { Bar, Venue } from '../src/types';
import { windowFor } from '../src/window';
import { contextFor, makeBars, makeBook, scenario } from './fixtures';

const votes = (ctx: FeatureContext): Record<string, number> =>
  Object.fromEntries(INDICATORS.map((i) => [i.id, i.vote(ctx)]));
const SEEDS = [1, 2, 3];
const SIGNED = ['willr', 'cci', 'rsi14', 'supertrend', 'psar', 'cvd1m', 'takerRatio', 'emaCross', 'macdHist'];
const expectSane = (v: Record<string, number>, tag: string) => {
  expect(Object.keys(v)).toHaveLength(31);
  for (const [id, x] of Object.entries(v)) {
    expect(Number.isFinite(x), `${tag} ${id}`).toBe(true);
    expect(Math.abs(x), `${tag} ${id}`).toBeLessThanOrEqual(1);
  }
};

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

  it('uptrend fixture: ≥ 28 of 31 votes > 0', () => {
    for (const seed of SEEDS) {
      const v = votes(scenario(1, seed));
      const up = Object.values(v).filter((x) => x > 0).length;
      expect(up, `seed=${seed} ${JSON.stringify(v)}`).toBeGreaterThanOrEqual(28);
    }
  });

  it('downtrend fixture: ≥ 28 of 31 votes < 0', () => {
    for (const seed of SEEDS) {
      const v = votes(scenario(-1, seed));
      const down = Object.values(v).filter((x) => x < 0).length;
      expect(down, `seed=${seed} ${JSON.stringify(v)}`).toBeGreaterThanOrEqual(28);
    }
  });

  it('key indicators vote with the trend (catches single-indicator sign flips)', () => {
    for (const seed of SEEDS) {
      const up = votes(scenario(1, seed));
      const down = votes(scenario(-1, seed));
      for (const id of SIGNED) {
        expect(up[id], `${id} up seed=${seed}`).toBeGreaterThan(0);
        expect(down[id], `${id} down seed=${seed}`).toBeLessThan(0);
      }
    }
  });

  it('flat price (sigma 0, drift 0): all votes finite and in [-1,1]', () => {
    expectSane(votes(contextFor(makeBars({ n: 3600, drift: 0, sigma: 0, buyShare: 0.5, seed: 11 }), null)), 'flat');
  });

  it('zero volume: all votes finite and in [-1,1]', () => {
    const zero = (b: Bar): Bar => ({
      ...b, buyVol: 0, sellVol: 0, trades: 0, bigBuyVol: 0, bigSellVol: 0,
      venueDelta: { 'binance-fut': 0, 'binance-spot': 0, coinbase: 0, bybit: 0 },
    });
    expectSane(votes(contextFor(makeBars({ n: 3600, drift: 1, buyShare: 0.5, seed: 12 }).map(zero), null)), 'zero-vol');
    expectSane(votes(contextFor(makeBars({ n: 3600, drift: 0, sigma: 0, buyShare: 0.5, seed: 13 }).map(zero), null)), 'flat+zero-vol');
  });

  it('no lookahead: bars at or after nowSec do not change any vote', () => {
    const bars = scenario(1, 1).bars1s;
    const nowSec = bars[bars.length - 1]!.t + 1;
    const window = windowFor('15m', nowSec - 1);
    const base = { nowSec, window, modelStrike: bars[0]!.o, book: null, deriv: null };
    const future = makeBars({ n: 600, drift: -20, buyShare: 0, seed: 99, t0: nowSec, p0: 50_000 });
    const before = votes(buildContext({ ...base, bars1s: bars }));
    const after = votes(buildContext({ ...base, bars1s: [...bars, ...future] }));
    expect(after).toEqual(before);
    expect(buildContext({ ...base, bars1s: [...bars, ...future] }).bars1s).toHaveLength(bars.length);
  });

  it('venueAgree = sign(overall) × (2f − 1) over active venues', () => {
    const mk = (d: Partial<Record<Venue, number>>): Bar[] =>
      Array.from({ length: 60 }, (_, i) => {
        const venueDelta = { 'binance-fut': 0, 'binance-spot': 0, coinbase: 0, bybit: 0, ...d };
        const net = Object.values(venueDelta).reduce((a, b) => a + b, 0);
        return {
          t: 1_765_584_000 + i, o: 100, h: 100, l: 100, c: 100,
          buyVol: 10 + Math.max(net, 0), sellVol: 10 + Math.max(-net, 0), trades: 4,
          bigBuyVol: 0, bigSellVol: 0, venueDelta,
        };
      });
    const va = (d: Partial<Record<Venue, number>>) => votes(contextFor(mk(d), null)).venueAgree;
    expect(va({ 'binance-fut': 2, 'binance-spot': 1, coinbase: 1, bybit: 1 })).toBeCloseTo(1);
    expect(va({ 'binance-fut': -2, 'binance-spot': -1, coinbase: -1, bybit: -1 })).toBeCloseTo(-1);
    expect(va({ 'binance-fut': 3, 'binance-spot': 1, coinbase: -1, bybit: -1 })).toBeCloseTo(0);
    expect(va({ 'binance-fut': 3, 'binance-spot': 1, coinbase: 1, bybit: -1 })).toBeCloseTo(0.5);
    // inactive venue (no delta at all) is excluded: 3 of 3 active agree
    expect(va({ 'binance-fut': 2, 'binance-spot': 1, coinbase: 1 })).toBeCloseTo(1);
    expect(va({})).toBe(0);
  });

  it('deltaZ is 0 when the delta stdev is 0', () => {
    const bars = makeBars({ n: 900, drift: 0, sigma: 0, buyShare: 0.5, seed: 14 }).map((b): Bar => ({
      ...b, buyVol: 3, sellVol: 1, bigBuyVol: 0, bigSellVol: 0,
      venueDelta: { 'binance-fut': 2, 'binance-spot': 0, coinbase: 0, bybit: 0 },
    }));
    expect(votes(contextFor(bars, null)).deltaZ).toBe(0);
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
