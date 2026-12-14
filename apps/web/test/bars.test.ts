import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHART_INTERVALS, DEFAULT_INTERVAL, INTERVAL_KEY, INTERVAL_SEC, MAX_BARS_LIMIT, barsCacheSec, candlesIn24h, chartBars,
  createTtlCache, foldInto, isHistoryInterval, loadInterval, parseBarsQuery, resampleTo, saveInterval, withLive, type OHLCV,
} from '../src/lib/bars';
import { bars1m } from '../src/lib/db/schema';
import type { WebDb } from '../src/lib/db/client';
import { barsHistory } from '../src/lib/queries/market';
import { createTempDb } from './helpers/tempDb';

const T = 1_800_000_000 - (1_800_000_000 % 3600); // an hour boundary
const b = (t: number, o: number, h: number, l: number, c: number, buyVol = 1, sellVol = 2): OHLCV => ({ t, o, h, l, c, buyVol, sellVol });

describe('chart intervals', () => {
  it('are 1s, 15s, 1m, 5m, 15m and 1h; 1m is the default; history only for 1m and up', () => {
    expect(CHART_INTERVALS).toEqual(['1s', '15s', '1m', '5m', '15m', '1h']);
    expect(DEFAULT_INTERVAL).toBe('1m');
    expect(CHART_INTERVALS.map((i) => INTERVAL_SEC[i])).toEqual([1, 15, 60, 300, 900, 3600]);
    expect(CHART_INTERVALS.filter(isHistoryInterval)).toEqual(['1m', '5m', '15m', '1h']);
  });

  it('show at most 24 hours: 1h = 24 candles, 15m = 96, 5m = 288, 1m = 1440 (the cap)', () => {
    expect(['1m', '5m', '15m', '1h'].map((i) => candlesIn24h(i as '1m'))).toEqual([1440, 288, 96, 24]);
    expect(MAX_BARS_LIMIT).toBe(1440);
  });

  it('parses /api/bars queries: known history intervals only, limit clamped to 24 h', () => {
    expect(parseBarsQuery(new URLSearchParams('interval=5m'))).toEqual({ interval: '5m', limit: 288 });
    expect(parseBarsQuery(new URLSearchParams('interval=1m&limit=60'))).toEqual({ interval: '1m', limit: 60 });
    expect(parseBarsQuery(new URLSearchParams('interval=1m&limit=99999'))).toEqual({ interval: '1m', limit: 1440 });
    expect(parseBarsQuery(new URLSearchParams('interval=1h&limit=500'))).toEqual({ interval: '1h', limit: 24 });
    expect(parseBarsQuery(new URLSearchParams('interval=1h&limit=0'))).toEqual({ interval: '1h', limit: 1 });
    expect(parseBarsQuery(new URLSearchParams('interval=1h&limit=abc'))).toEqual({ interval: '1h', limit: 24 });
    for (const bad of ['interval=1s', 'interval=4h', 'interval=1d', '']) expect(parseBarsQuery(new URLSearchParams(bad))).toBeNull();
  });

  it('caches about 5 s for 1m and longer for larger candles', () => {
    expect(barsCacheSec('1m')).toBe(5);
    expect(barsCacheSec('5m')).toBeGreaterThan(5);
    expect(barsCacheSec('1h')).toBeGreaterThan(barsCacheSec('15m'));
    expect(barsCacheSec('1h')).toBeLessThanOrEqual(120); // the live 1s buffer (900 s) must still cover the gap
  });

  it('remembers the chosen interval; anything unknown falls back to 1m', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    expect(loadInterval(storage)).toBe('1m');
    saveInterval(storage, '15m');
    expect(store.get(INTERVAL_KEY)).toBe('15m');
    expect(loadInterval(storage)).toBe('15m');
    store.set(INTERVAL_KEY, '1d');
    expect(loadInterval(storage)).toBe('1m');
    expect(loadInterval(null)).toBe('1m');
    const throwing = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    expect(loadInterval(throwing)).toBe('1m');
    expect(() => saveInterval(throwing, '5m')).not.toThrow();
  });
});

describe('folding live 1s bars into any interval', () => {
  it('foldInto updates the current candle (h/l/c, volumes) or opens the next', () => {
    let bars: OHLCV[] = [b(T, 100, 101, 99, 100)];
    bars = foldInto(bars, b(T + 299, 100, 105, 100, 104), 300);
    expect(bars).toEqual([b(T, 100, 105, 99, 104, 2, 4)]);
    bars = foldInto(bars, b(T + 300, 104, 104, 90, 91), 300);
    expect(bars).toEqual([b(T, 100, 105, 99, 104, 2, 4), b(T + 300, 104, 104, 90, 91)]);
    expect(foldInto(bars, b(T + 10, 1, 1, 1, 1), 300)).toBe(bars); // older than the current candle: ignored
    expect(foldInto([], b(T + 3700, 5, 6, 4, 5), 3600)).toEqual([b(T + 3600, 5, 6, 4, 5)]);
    expect(foldInto([b(T, 1, 1, 1, 1), b(T + 60, 1, 1, 1, 1)], b(T + 120, 1, 1, 1, 1), 60, 2).map((x) => x.t)).toEqual([T + 60, T + 120]);
  });

  it('resampleTo builds any candle size from finer bars', () => {
    const ms = [b(T, 10, 12, 9, 11), b(T + 60, 11, 15, 11, 14), b(T + 900, 14, 14, 13, 13)];
    expect(resampleTo(ms, 900)).toEqual([b(T, 10, 15, 9, 14, 2, 4), b(T + 900, 14, 14, 13, 13)]);
  });

  it('withLive folds many seconds into the tail without touching the history objects', () => {
    const history = [b(T, 100, 100, 100, 100, 0, 0)];
    const frozen = Object.freeze({ ...history[0]! });
    const live = Array.from({ length: 900 }, (_, i) => b(T + i, 100, 100 + i, 100 - i, 100 + i, 1, 1));
    const out = withLive([frozen], live, 3600, T);
    expect(out).toEqual([b(T, 100, 999, -799, 999, 900, 900)]);
    expect(frozen).toEqual(history[0]);
  });

  it('withLive appends only the 1s bars the history does not cover yet (t >= through)', () => {
    const history = [b(T, 100, 110, 95, 105, 10, 10)]; // 1h candle from stored minutes up to T + 120
    const live = [b(T + 60, 1, 999, 1, 1), b(T + 120, 105, 112, 104, 111), b(T + 3600, 111, 113, 110, 112)];
    const out = withLive(history, live, 3600, T + 120);
    expect(out).toEqual([b(T, 100, 112, 95, 111, 11, 12), b(T + 3600, 111, 113, 110, 112)]);
    expect(history).toEqual([b(T, 100, 110, 95, 105, 10, 10)]); // not mutated
  });

  it('chartBars: 1s/15s from the socket; 1m and up from history plus live, at most 24 h', () => {
    const live = { bars1s: [b(T + 7200, 1, 1, 1, 1)], bars15s: [b(T + 7200, 2, 2, 2, 2)], bars1m: [b(T + 7140, 3, 3, 3, 3), b(T + 7200, 4, 4, 4, 4)] };
    expect(chartBars('1s', live, null)).toBe(live.bars1s);
    expect(chartBars('15s', live, null)).toBe(live.bars15s);
    // No history (no database, or it failed): the socket's real 1m bars, resampled.
    expect(chartBars('1m', live, null)).toEqual(live.bars1m);
    expect(chartBars('1h', live, null)).toEqual([b(T + 3600, 3, 3, 3, 3, 1, 2), b(T + 7200, 4, 4, 4, 4)]);
    const hist = { interval: '1h' as const, bars: Array.from({ length: 30 }, (_, i) => b(T - (29 - i) * 3600, 5, 5, 5, 5)), through: T + 60 };
    const out = chartBars('1h', live, hist);
    expect(out).toHaveLength(24);
    expect(out.at(-1)).toEqual(b(T + 7200, 1, 1, 1, 1));
    // Empty history falls back to the live bars.
    expect(chartBars('1m', live, { interval: '1m', bars: [], through: null })).toEqual(live.bars1m);
  });
});

describe('createTtlCache', () => {
  it('serves a value until it expires and shares one load between concurrent callers', async () => {
    let now = 0;
    const cache = createTtlCache<number>(() => now);
    let loads = 0;
    const load = async () => ++loads;
    expect(await Promise.all([cache.get('k', 5000, load), cache.get('k', 5000, load)])).toEqual([1, 1]);
    now = 4999;
    expect(await cache.get('k', 5000, load)).toBe(1);
    now = 5000;
    expect(await cache.get('k', 5000, load)).toBe(2);
  });

  it('evicts expired entries on access, so old keys do not pile up', async () => {
    let now = 0;
    const cache = createTtlCache<number>(() => now);
    await cache.get('a', 1000, async () => 1);
    await cache.get('b', 5000, async () => 2);
    expect(cache.size()).toBe(2);
    now = 1000;
    await cache.get('b', 5000, async () => 3);
    expect(cache.size()).toBe(1); // 'a' expired and was dropped
  });

  it('does not keep a failed load', async () => {
    const cache = createTtlCache<number>(() => 0);
    await expect(cache.get('k', 5000, async () => { throw new Error('db'); })).rejects.toThrow('db');
    expect(await cache.get('k', 5000, async () => 7)).toBe(7);
  });
});

describe.skipIf(!process.env.DATABASE_URL)('barsHistory (bars_1m aggregated in Postgres)', () => {
  let db: WebDb;
  let close: () => Promise<void>;
  const NOW = T + 2 * 3600 + 130; // 2 h 2 min 10 s past T
  beforeAll(async () => {
    ({ db, close } = await createTempDb(process.env.DATABASE_URL!));
    // Every minute from 26 h ago to the last closed minute, price = minute index.
    const rows = [];
    for (let t = T + 2 * 3600 + 60 - 26 * 3600; t <= T + 2 * 3600 + 60; t += 60) {
      const i = (t - T) / 60;
      rows.push({ t, o: i, h: i + 0.5, l: i - 0.5, c: i + 0.25, buyVol: 1, sellVol: 2 });
    }
    for (let i = 0; i < rows.length; i += 500) await db.insert(bars1m).values(rows.slice(i, i + 500));
  });
  afterAll(() => close?.());

  it('aggregates OHLC and buy/sell volume per candle, oldest first, through = end of the newest minute', async () => {
    const h = await barsHistory(db, '15m', 96, NOW);
    expect(h.interval).toBe('15m');
    expect(h.through).toBe(T + 2 * 3600 + 120);
    expect(h.bars).toHaveLength(96);
    const lastFull = h.bars.at(-2)!; // T + 1h45 .. T + 2h: minutes 105..119
    expect(lastFull).toEqual({ t: T + 6300, o: 105, h: 119.5, l: 104.5, c: 119.25, buyVol: 15, sellVol: 30 });
    expect(h.bars.at(-1)).toEqual({ t: T + 7200, o: 120, h: 121.5, l: 119.5, c: 121.25, buyVol: 2, sellVol: 4 }); // forming
    expect(h.bars[0]!.t).toBe(T + 7200 - 95 * 900);
  });

  it('never goes past the last 24 h, whatever the limit', async () => {
    const h = await barsHistory(db, '1m', 1440, NOW);
    expect(h.bars).toHaveLength(1440 - 1); // the forming minute is not stored yet
    expect(h.bars[0]!.t).toBe(Math.floor(NOW / 60) * 60 - 1439 * 60);
    const hours = await barsHistory(db, '1h', 24, NOW);
    expect(hours.bars).toHaveLength(24);
    expect(hours.bars[0]!.t).toBe(T + 7200 - 23 * 3600);
    expect((await barsHistory(db, '5m', 3, NOW)).bars.map((x) => x.t)).toEqual([T + 7200 - 600, T + 7200 - 300, T + 7200]);
  });
});

describe('GET /api/bars', () => {
  let history: { interval: string; bars: OHLCV[]; through: number | null };
  let calls: { interval: string; limit: number }[] = [];
  beforeEach(() => {
    vi.resetModules();
    calls = [];
    history = { interval: '5m', bars: Array.from({ length: 288 }, (_, i) => b(T + i * 300, i, i, i, i)), through: T + 287 * 300 + 60 };
    vi.doMock('../src/lib/db/client', () => ({ getDb: () => ({}) }));
    vi.doMock('../src/lib/queries/market', () => ({
      barsHistory: async (_db: unknown, interval: string, limit: number) => (calls.push({ interval, limit }), history),
    }));
  });
  afterEach(() => {
    vi.doUnmock('../src/lib/db/client');
    vi.doUnmock('../src/lib/queries/market');
  });

  it('serves public JSON with a short cache, and caches in process', async () => {
    const { GET } = await import('../src/app/api/bars/route');
    const res = await GET(new Request('http://x/api/bars?interval=5m'));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe(`public, max-age=${barsCacheSec('5m')}, s-maxage=${barsCacheSec('5m')}`);
    expect(await res.json()).toEqual(history);
    await GET(new Request('http://x/api/bars?interval=5m'));
    expect(calls).toHaveLength(1);
  });

  it('caches one full 24 h result per interval and slices the limit from it', async () => {
    const { GET } = await import('../src/app/api/bars/route');
    for (const limit of [3, 10, 288, 50]) {
      const res = await GET(new Request(`http://x/api/bars?interval=5m&limit=${limit}`));
      const body = (await res.json()) as typeof history;
      expect(body.bars).toEqual(history.bars.slice(-limit));
      expect(body.through).toBe(history.through);
    }
    expect(calls).toEqual([{ interval: '5m', limit: 288 }]);
  });

  it('rejects unknown intervals', async () => {
    const { GET } = await import('../src/app/api/bars/route');
    const res = await GET(new Request('http://x/api/bars?interval=4h'));
    expect(res.status).toBe(400);
  });

  it('503 without a database', async () => {
    vi.doMock('../src/lib/db/client', () => ({ getDb: () => null }));
    const { GET } = await import('../src/app/api/bars/route');
    expect((await GET(new Request('http://x/api/bars?interval=1m'))).status).toBe(503);
  });
});
