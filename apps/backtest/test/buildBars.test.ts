import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Bar } from '@dexup/core';
import { afterEach, describe, expect, it } from 'vitest';
import { buildDayBars, mergeFlow, parseAggTradeRow, readBars, writeBars } from '../src/buildBars';

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const T0 = 1797033600; // 2026-12-12 00:00:00 UTC

const pick = (b: Bar) => [b.t, b.o, b.h, b.l, b.c, b.buyVol, b.sellVol, b.trades, b.bigBuyVol, b.bigSellVol];

describe('parseAggTradeRow', () => {
  it('skips the futures header and maps is_buyer_maker true to a taker sell', () => {
    expect(parseAggTradeRow(['agg_trade_id', 'price', 'quantity', 'first_trade_id', 'last_trade_id', 'transact_time', 'is_buyer_maker'], 'binance-fut')).toBeNull();
    const t = parseAggTradeRow(['2', '101.0', '2.0', '2', '2', '1797033600900', 'true'], 'binance-fut');
    expect(t).toEqual({ venue: 'binance-fut', id: '2', tsMs: 1797033600900, price: 101, size: 2, side: 'sell' });
  });

  it('reads spot rows with microsecond timestamps and capitalised booleans', () => {
    const t = parseAggTradeRow(['10', '100.5', '0.25', '10', '10', '1797033600156710', 'False', 'True'], 'binance-spot');
    expect(t).toEqual({ venue: 'binance-spot', id: '10', tsMs: 1797033600156.71, price: 100.5, size: 0.25, side: 'buy' });
  });
});

describe('buildDayBars', () => {
  it('builds the expected 1s bars from a 6-row CSV (taker side mapping, empty-second fill)', async () => {
    const bars = await buildDayBars(fixture('fut-6rows.csv'), 'binance-fut', { endSec: T0 + 6 });
    expect(bars.map(pick)).toEqual([
      // t, o, h, l, c, buyVol, sellVol, trades, bigBuy, bigSell
      [T0, 100, 101, 100, 101, 1, 2, 2, 0, 0],
      [T0 + 1, 99.5, 99.5, 99.5, 99.5, 0, 0.5, 1, 0, 0],
      [T0 + 2, 99.5, 99.5, 99.5, 99.5, 0, 0, 0, 0, 0], // empty second: flat at last close
      [T0 + 3, 99.5, 99.5, 99.5, 99.5, 0, 0, 0, 0, 0],
      [T0 + 4, 102, 102.5, 102, 102.5, 4, 0, 2, 0, 0],
      [T0 + 5, 101.5, 101.5, 101.5, 101.5, 0, 4000, 1, 0, 4000], // 406k USD ≥ bigTradeUsd
    ]);
    expect(bars[0]!.venueDelta['binance-fut']).toBe(-1);
    expect(bars[4]!.venueDelta['binance-fut']).toBe(4);
    expect(bars[0]!.venueDelta['binance-spot']).toBe(0);
  });

  it('stops at the last trade second when no endSec is given', async () => {
    const bars = await buildDayBars(fixture('fut-6rows.csv'), 'binance-fut');
    expect(bars.map((b) => b.t)).toEqual([T0, T0 + 1, T0 + 2, T0 + 3, T0 + 4, T0 + 5]);
  });
});

describe('mergeFlow', () => {
  it('adds the second venue’s volume and delta to the primary bars, keeping primary prices', async () => {
    const fut = await buildDayBars(fixture('fut-6rows.csv'), 'binance-fut', { endSec: T0 + 6 });
    const spot = await buildDayBars(fixture('spot-3rows.csv'), 'binance-spot');
    const m = mergeFlow(fut, spot);
    expect(m.map(pick)[0]).toEqual([T0, 100, 101, 100, 101, 1.25, 2.75, 4, 0, 0]);
    expect(m[0]!.venueDelta).toEqual({ 'binance-fut': -1, 'binance-spot': -0.5, coinbase: 0, bybit: 0 });
    expect(m[2]!.buyVol).toBe(1.5);
    expect(m[2]!.c).toBe(99.5);
    expect(m).toHaveLength(6);
  });
});

describe('bars file', () => {
  let dir = '';
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

  it('round-trips bars through the Float64 column file', async () => {
    dir = mkdtempSync(join(tmpdir(), 'dexup-bars-'));
    const bars = await buildDayBars(fixture('fut-6rows.csv'), 'binance-fut', { endSec: T0 + 6 });
    const path = join(dir, '2026-12-12.bin');
    writeBars(path, bars);
    expect(readBars(path)).toEqual(bars);
  });
});
