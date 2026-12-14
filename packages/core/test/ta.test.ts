import { describe, it, expect } from 'vitest';
import * as ta from '../src/ta';
import type { Bar } from '../src/types';

const bar = (c: number, h = c, l = c, vol = 0, t = 0): Bar => ({
  t, o: c, h, l, c, buyVol: vol, sellVol: 0, trades: 0, bigBuyVol: 0, bigSellVol: 0,
  venueDelta: { 'binance-fut': 0, 'binance-spot': 0, coinbase: 0, bybit: 0 },
});
const last = <T,>(a: T[]) => a[a.length - 1]!;
const rising = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

describe('ta basics', () => {
  it('sma', () => {
    expect(ta.sma([1, 2, 3, 4, 5], 3)).toEqual([NaN, NaN, 2, 3, 4]);
  });
  it('ema seeded with SMA', () => {
    expect(ta.ema([1, 2, 3, 4, 5], 3)).toEqual([NaN, NaN, 2, 3, 4]);
  });
  it('short input returns all NaN, same length', () => {
    expect(ta.ema([1, 2], 5)).toEqual([NaN, NaN]);
    expect(ta.rsi([1, 2], 14)).toEqual([NaN, NaN]);
    expect(ta.atr([bar(1)], 14)).toEqual([NaN]);
  });
  it('rsi extremes', () => {
    expect(last(ta.rsi(rising(20), 14))).toBe(100);
    expect(last(ta.rsi(rising(20).reverse(), 14))).toBe(0);
  });
  it('macd shapes', () => {
    const m = ta.macd(rising(60), 12, 26, 9);
    expect(m.macd.length).toBe(60);
    expect(Number.isNaN(m.macd[24]!)).toBe(true);
    expect(Number.isNaN(m.macd[25]!)).toBe(false);
    expect(Number.isNaN(m.signal[32]!)).toBe(true);
    expect(Number.isNaN(m.signal[33]!)).toBe(false);
    expect(last(m.hist)).toBeCloseTo(last(m.macd) - last(m.signal), 10);
  });
  it('bollinger constant series', () => {
    const b = ta.bollinger(Array(30).fill(5), 20, 2);
    expect(last(b.bandwidth)).toBe(0);
    expect(last(b.pctB)).toBe(0.5);
    expect(last(b.mid)).toBe(5);
  });
  it('atr constant range 2', () => {
    const bars = Array.from({ length: 30 }, () => bar(10, 11, 9));
    expect(last(ta.atr(bars, 14))).toBeCloseTo(2, 10);
  });
  it('obv', () => {
    expect(ta.obv([bar(1, 1, 1, 1), bar(2, 2, 2, 2), bar(1, 1, 1, 3)])).toEqual([0, 2, -1]);
    expect(ta.obv([bar(1, 1, 1, 1), bar(2, 2, 2, 2), bar(3, 3, 3, 3)])).toEqual([0, 2, 5]);
    expect(ta.obv([bar(1, 1, 1, 1), bar(1, 1, 1, 5)])).toEqual([0, 0]);
  });
  it('donchian', () => {
    const bars = [1, 5, 3, 2, 4].map((h) => bar(h, h, h - 1));
    const d = ta.donchian(bars, 3);
    expect(last(d.upper)).toBe(4);
    expect(last(d.lower)).toBe(1);
    expect(d.upper[1]).toBeNaN();
  });
  it('linregSlope', () => {
    expect(last(ta.linregSlope([1, 2, 3, 4, 5], 5))).toBeCloseTo(1, 10);
  });
  it('zscore', () => {
    expect(last(ta.zscore([1, 2, 3, 4, 5], 5))).toBeCloseTo(2 / Math.sqrt(2), 10);
    expect(last(ta.zscore([3, 3, 3], 3))).toBe(0);
  });
  it('vwap cumulative, falls back to close', () => {
    const bars = [bar(10, 10, 10, 0), bar(10, 12, 8, 2), bar(20, 20, 20, 2)];
    const v = ta.vwap(bars);
    expect(v[0]).toBe(10);
    expect(v[1]).toBeCloseTo(10, 10);
    expect(v[2]).toBeCloseTo(15, 10);
  });
  it('roc', () => {
    expect(last(ta.roc([100, 110], 1))).toBeCloseTo(10, 10);
  });
  it('willr and cci and stoch bounds', () => {
    const bars = rising(30).map((c) => bar(c, c + 1, c - 1));
    expect(last(ta.willr(bars, 14))).toBeGreaterThanOrEqual(-100);
    expect(last(ta.willr(bars, 14))).toBeLessThanOrEqual(0);
    expect(last(ta.cci(bars, 20))).toBeGreaterThan(0);
    const s = ta.stoch(bars, 14, 3);
    expect(last(s.k)).toBeGreaterThan(50);
    expect(Number.isNaN(last(s.d))).toBe(false);
  });
  it('stochRsi, tsi, ao, mfi produce finite tail', () => {
    const x = Array.from({ length: 80 }, (_, i) => 100 + Math.sin(i / 3) * 5 + i * 0.1);
    const bars = x.map((c, i) => bar(c, c + 1, c - 1, 1 + (i % 3)));
    expect(Number.isFinite(last(ta.stochRsi(x, 14, 3, 3).k))).toBe(true);
    expect(Number.isFinite(last(ta.tsi(x, 25, 13)))).toBe(true);
    expect(Number.isFinite(last(ta.ao(bars)))).toBe(true);
    const m = last(ta.mfi(bars, 14));
    expect(m).toBeGreaterThanOrEqual(0);
    expect(m).toBeLessThanOrEqual(100);
  });
  it('adx trending up has pdi > mdi', () => {
    const bars = rising(60).map((c) => bar(c, c + 1, c - 1));
    const a = ta.adx(bars, 14);
    expect(last(a.pdi)).toBeGreaterThan(last(a.mdi));
    expect(last(a.adx)).toBeGreaterThan(50);
  });
  it('keltner and ichimoku', () => {
    const bars = rising(60).map((c) => bar(c, c + 1, c - 1));
    const k = ta.keltner(bars, 20, 2);
    expect(last(k.upper)).toBeGreaterThan(last(k.mid));
    const i = ta.ichimoku(bars);
    expect(last(i.tenkan)).toBeGreaterThan(last(i.kijun));
  });
  it('psar flips down after a drop', () => {
    const closes = [...rising(20), ...rising(20).map((v) => 20 - v)];
    const bars = closes.map((c) => bar(c, c + 0.5, c - 0.5));
    const p = ta.psar(bars, 0.02, 0.2);
    expect(p.dir[15]).toBe(1);
    expect(last(p.dir)).toBe(-1);
  });
  it('supertrend flips to -1 after sharp drop', () => {
    const closes = [...Array.from({ length: 20 }, (_, i) => 100 + i), ...Array.from({ length: 10 }, (_, i) => 119 - i * 6)];
    const bars = closes.map((c) => bar(c, c + 1, c - 1));
    const s = ta.supertrend(bars, 10, 3);
    expect(s.dir[19]).toBe(1);
    expect(last(s.dir)).toBe(-1);
    expect(last(s.line)).toBeGreaterThan(last(closes.map((c) => c)));
  });
  it('supertrend flips on the bar whose close is below the current final lower band but above the previous one', () => {
    const mk = (c: number, h = c + 0.1, l = c - 0.1) => bar(c, h, l);
    const bars = Array.from({ length: 25 }, (_, i) => mk(100 + i * 0.1));
    const lc = bars[24]!.c - 0.1;
    bars.push(mk(lc, lc + 4, lc));
    const s = ta.supertrend(bars, 10, 3);
    expect(s.dir[24]).toBe(1);
    expect(lc).toBeGreaterThan(s.line[24]!); // above the previous band
    expect(lc).toBeLessThan(s.line[25]!); // below the new band
    expect(s.dir[25]).toBe(-1);
  });
  it('warm-up dir is 0 for supertrend and psar', () => {
    const bars = rising(30).map((c) => bar(c, c + 1, c - 1));
    const s = ta.supertrend(bars, 10, 3);
    s.line.forEach((v, i) => {
      if (Number.isNaN(v)) expect(s.dir[i]).toBe(0);
    });
    expect(Number.isNaN(s.line[0]!)).toBe(true);
    expect(ta.psar(bars, 0.02, 0.2).dir[0]).toBe(0);
    expect(ta.psar(bars, 0.02, 0.2).dir[1]).toBe(1);
  });
});
