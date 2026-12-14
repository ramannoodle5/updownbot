import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Bar, FEATURE_NAMES } from '@dexup/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeBars } from '../src/buildBars';
import { type Dataset, buildDataset } from '../src/dataset';
import { FEATURE_VERSION, availableDates, buildDayRows, cachePath, loadDataset, readDayCache, sourceHash, writeDayCache } from '../src/datasetFiles';

const D1 = Date.parse('2026-12-06T00:00:00Z') / 1000;

function dayBars(start: number, seed: number): Bar[] {
  let s = seed;
  const r = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  let p = 45000;
  return Array.from({ length: 86_400 }, (_, i) => {
    const o = p;
    p += (r() - 0.5) * 10;
    return {
      t: start + i, o, h: Math.max(o, p), l: Math.min(o, p), c: p, buyVol: r(), sellVol: r(), trades: 3, bigBuyVol: 0, bigSellVol: 0,
      venueDelta: { 'binance-fut': 0, 'binance-spot': 0, coinbase: 0, bybit: 0 },
    };
  });
}

describe('dataset day files', () => {
  let dir = '';
  let barsDir = '';
  const d1 = dayBars(D1, 1);
  const d2 = dayBars(D1 + 86_400, 2);
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dexup-ds-'));
    barsDir = join(dir, 'bars');
    writeBars(join(barsDir, '2026-12-06.bin'), d1);
    writeBars(join(barsDir, '2026-12-07.bin'), d2);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('keys the cache on a hash of the core and dataset source (feature version)', () => {
    expect(FEATURE_VERSION).toMatch(/^[0-9a-f]{12}$/);
    const p = cachePath('/c', '5m', 5, '2026-12-06');
    expect(p).toBe(join('/c', 'dataset', `5m-s5-${FEATURE_VERSION}`, '2026-12-06.bin'));
    expect(sourceHash([['a.ts', 'x']])).not.toBe(sourceHash([['a.ts', 'y']]));
    expect(sourceHash([['a.ts', 'x']])).toBe(sourceHash([['a.ts', 'x']]));
  });

  it('lists the dates that have bars', () => {
    expect(availableDates(barsDir)).toEqual(['2026-12-06', '2026-12-07']);
  });

  it('builds one day’s rows with the previous day as warm-up, identical to one continuous pass', () => {
    const day2 = buildDayRows('5m', '2026-12-07', 300, barsDir);
    expect(day2.hadPrev).toBe(true);
    expect(day2.meta[0]!.tSec).toBe(D1 + 86_400 + 5); // first window of the day already has warm-up
    expect(day2.meta.every((m) => m.tSec >= D1 + 86_400 && m.tSec < D1 + 2 * 86_400)).toBe(true);
    expect(day2.meta).toHaveLength(288);
    const all = buildDataset([d1, d2.slice(0, 900)], '5m', 300); // continuous pass across midnight
    const k = all.meta.findIndex((m) => m.tSec === D1 + 86_400 + 5);
    expect(Array.from(day2.X[0]!)).toEqual(Array.from(all.X[k]!));
    expect(day2.y[0]).toBe(all.y[k]);
  }, 30_000);

  it('round-trips the day cache and loads the dataset in date order', async () => {
    const ds: Dataset = {
      X: [Float64Array.from(FEATURE_NAMES, (_, i) => i / 10), Float64Array.from(FEATURE_NAMES, () => -1)],
      y: Uint8Array.from([1, 0]),
      meta: [
        { slug: `btc-updown-5m-${D1}`, tSec: D1 + 5 },
        { slug: `btc-updown-5m-${D1 + 300}`, tSec: D1 + 310 },
      ],
    };
    const p = cachePath(join(dir, 'cache'), '5m', 5, '2026-12-06');
    writeDayCache(p, ds, false);
    expect(readDayCache(p, '5m')).toEqual({ ...ds, hadPrev: false });

    const loaded = await loadDataset('5m', ['2026-12-06', '2026-12-07'], 300, { barsDir, cacheDir: join(dir, 'cache2'), workers: 1, log: () => {} });
    expect(loaded.meta[0]!.tSec).toBe(D1 + 5 * 3600 + 5); // day 1 has no warm-up before 05:00
    expect(loaded.meta.filter((m) => m.tSec >= D1 + 86_400)).toHaveLength(288);
    expect(loaded.y).toHaveLength(loaded.X.length);
  }, 30_000);
});
