import { describe, it, expect } from 'vitest';
import { BarAggregator, resample, twap60 } from '../src/bars';
import type { Bar, Trade } from '../src/bars';

const tr = (tsMs: number, price: number, size: number, side: 'buy' | 'sell', id: string, venue: Trade['venue'] = 'coinbase'): Trade => ({
  venue, id, tsMs, price, size, side,
});

const mkBar = (t: number, c: number, over: Partial<Bar> = {}): Bar => ({
  t, o: c, h: c, l: c, c, buyVol: 0, sellVol: 0, trades: 0, bigBuyVol: 0, bigSellVol: 0,
  venueDelta: { 'binance-fut': 0, 'binance-spot': 0, coinbase: 0, bybit: 0 }, ...over,
});

describe('BarAggregator', () => {
  it('aggregates buy/sell volume by taker side', () => {
    const a = new BarAggregator();
    a.add(tr(100, 100, 0.5, 'buy', '1'));
    a.add(tr(200, 101, 0.25, 'buy', '2'));
    a.add(tr(300, 99, 0.1, 'sell', '3', 'bybit'));
    const b = a.closeUpTo(1)[0]!;
    expect(b.t).toBe(0);
    expect(b.buyVol).toBe(0.75);
    expect(b.sellVol).toBe(0.1);
    expect(b.trades).toBe(3);
    expect([b.o, b.h, b.l, b.c]).toEqual([100, 101, 99, 99]);
    expect(b.venueDelta).toEqual({ 'binance-fut': 0, 'binance-spot': 0, coinbase: 0.75, bybit: -0.1 });
  });

  it('dedupes by venue+tradeId', () => {
    const a = new BarAggregator();
    a.add(tr(100, 100, 1, 'buy', 'x'));
    a.add(tr(100, 100, 1, 'buy', 'x'));
    a.add(tr(100, 100, 1, 'buy', 'x', 'bybit'));
    const b = a.closeUpTo(1)[0]!;
    expect(b.trades).toBe(2);
    expect(b.buyVol).toBe(2);
  });

  it('fills empty seconds', () => {
    const a = new BarAggregator();
    a.add(tr(0, 100, 1, 'buy', '1'));
    a.add(tr(3000, 105, 1, 'sell', '2'));
    const bars = a.closeUpTo(4);
    expect(bars.map((b) => b.t)).toEqual([0, 1, 2, 3]);
    for (const i of [1, 2]) {
      expect([bars[i]!.o, bars[i]!.h, bars[i]!.l, bars[i]!.c]).toEqual([100, 100, 100, 100]);
      expect(bars[i]!.buyVol).toBe(0);
      expect(bars[i]!.trades).toBe(0);
    }
  });

  it('emits nothing before any trade and only closed bars', () => {
    const a = new BarAggregator();
    expect(a.closeUpTo(10)).toEqual([]);
    a.add(tr(5000, 100, 1, 'buy', '1'));
    expect(a.closeUpTo(5)).toEqual([]);
    expect(a.closeUpTo(6).map((b) => b.t)).toEqual([5]);
    expect(a.closeUpTo(6)).toEqual([]);
    expect(a.closeUpTo(8).map((b) => b.t)).toEqual([6, 7]);
  });

  it('ignores late trades and counts them', () => {
    const a = new BarAggregator();
    a.add(tr(0, 100, 1, 'buy', '1'));
    a.closeUpTo(2);
    a.add(tr(500, 100, 1, 'buy', '2'));
    expect(a.lateCount).toBe(1);
    expect(a.closeUpTo(3)[0]!.trades).toBe(0);
  });

  it('big trade', () => {
    const a = new BarAggregator();
    a.add(tr(0, 100000, 2.5, 'buy', '1')); // 250000
    a.add(tr(0, 100000, 2.4, 'sell', '2')); // 240000
    a.add(tr(0, 100000, 3, 'sell', '3'));
    const b = a.closeUpTo(1)[0]!;
    expect(b.bigBuyVol).toBe(2.5);
    expect(b.bigSellVol).toBe(3);
  });
});

describe('resample', () => {
  it('resample 60', () => {
    const bars = Array.from({ length: 120 }, (_, i) =>
      mkBar(i, 100 + i, { h: 100 + i, l: 100 + i, buyVol: 1, trades: 1, venueDelta: { 'binance-fut': 0, 'binance-spot': 0, coinbase: 1, bybit: 0 } }));
    const r = resample(bars, 60);
    expect(r).toHaveLength(2);
    expect(r.map((b) => b.t)).toEqual([0, 60]);
    expect(r[0]!.o).toBe(100);
    expect(r[0]!.c).toBe(159);
    expect(r[0]!.h).toBe(159);
    expect(r[0]!.l).toBe(100);
    expect(r[0]!.buyVol).toBe(60);
    expect(r[0]!.trades).toBe(60);
    expect(r[0]!.venueDelta.coinbase).toBe(60);
  });

  it('buckets align to multiples of sec', () => {
    const bars = [mkBar(14, 1), mkBar(15, 2), mkBar(29, 3), mkBar(30, 4)];
    expect(resample(bars, 15).map((b) => b.t)).toEqual([0, 15, 30]);
  });
});

describe('twap60', () => {
  it('twap60', () => {
    const bars = Array.from({ length: 60 }, (_, i) => mkBar(i, i + 1));
    expect(twap60(bars, 60)).toBe(30.5);
  });
  it('null with too few bars', () => {
    const bars = Array.from({ length: 20 }, (_, i) => mkBar(i, i + 1));
    expect(twap60(bars, 60)).toBeNull();
  });
  it('only uses [atSec-60, atSec)', () => {
    const bars = Array.from({ length: 100 }, (_, i) => mkBar(i, i < 60 ? 1000 : 10));
    expect(twap60(bars, 90)).toBe((30 * 1000 + 30 * 10) / 60);
  });
});
