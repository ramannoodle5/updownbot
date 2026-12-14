import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BACKFILL_EVERY_MS, BACKFILL_SEC, BINANCE_KLINES, COINBASE_CANDLES, REQUEST_GAP_MS, SOURCES_KEY,
  binanceBar, coinbaseBar, coinbaseMinuteRanges, createBackfill, dbBackfillStore, mergeRanges, missingMinutes, planRequests, recentBars1m, startBackfill, toRanges,
  type BackfillStore, type MinuteRange,
} from '../src/backfill.ts';
import type { Db } from '../src/db/client.ts';
import type { BarRow } from '../src/db/repo.ts';
import * as schema from '../src/db/schema.ts';

const NOW_SEC = 1_800_000_030; // 30 s into a minute
// Newest closed minute − 120 s: the engine writes its own just-closed minutes, so stay clear of them.
const LAST = Math.floor(NOW_SEC / 60) * 60 - 60 - 120;
// Rounded up, so the oldest minute does not drift in and out of the window every hour.
const FIRST = Math.ceil((NOW_SEC - BACKFILL_SEC) / 60) * 60;

/** A Binance USDⓈ-M kline: strings, open time in ms, taker buy base volume at index 9. */
const kline = (t: number, c = 100_000): unknown[] => [
  t * 1000, String(c - 5), String(c + 10), String(c - 10), String(c), '12.5', t * 1000 + 59_999, '1250000', 900, '7.5', '750000', '0',
];
/** A Coinbase Exchange candle: [time, low, high, open, close, volume]. */
const candle = (t: number, c = 100_000): number[] => [t, c - 10, c + 10, c - 5, c, 3.2];

/** In-memory bars_1m with insert-if-absent semantics. */
function memStore(seed: number[] = []): BackfillStore & { rows: Map<number, BarRow>; coinbase: MinuteRange[]; sources: string[]; failInsert?: boolean } {
  const rows = new Map<number, BarRow>(seed.map((t) => [t, { t, o: 1, h: 1, l: 1, c: 1, buyVol: 1, sellVol: 1 }]));
  const coinbase: MinuteRange[] = [];
  const sources: string[] = [];
  const store = {
    rows,
    coinbase,
    sources,
    failInsert: false,
    minutes: async (from: number, to: number) => [...rows.keys()].filter((t) => t >= from && t <= to).sort((a, b) => a - b),
    insert: async (bars: BarRow[], source: 'binance-fut' | 'coinbase') => {
      if (store.failInsert) throw new Error('connection refused');
      sources.push(source);
      const added: number[] = [];
      for (const b of bars) if (!rows.has(b.t)) { rows.set(b.t, b); added.push(b.t); }
      if (source === 'coinbase' && added.length) coinbase.push(...toRanges(added.sort((a, b) => a - b)));
      return added;
    },
  };
  return store;
}

type Handler = (url: URL) => { status: number; body?: unknown } | Error;

/** A stubbed fetch serving klines/candles for the requested range; records each request and its clock time. */
function stubFetch(clock: { ms: number }, handle: { binance?: Handler; coinbase?: Handler } = {}) {
  const requests: { url: URL; atMs: number; signal?: AbortSignal | null }[] = [];
  const binanceDefault: Handler = (u) => {
    const start = Number(u.searchParams.get('startTime')) / 1000;
    const end = Number(u.searchParams.get('endTime')) / 1000;
    const limit = Number(u.searchParams.get('limit'));
    const out: unknown[] = [];
    for (let t = start; t <= end && out.length < limit; t += 60) out.push(kline(t));
    return { status: 200, body: out };
  };
  const coinbaseDefault: Handler = (u) => {
    const start = Date.parse(u.searchParams.get('start')!) / 1000;
    const end = Date.parse(u.searchParams.get('end')!) / 1000;
    const out: number[][] = [];
    for (let t = end; t >= start; t -= 60) out.push(candle(t)); // newest first
    return { status: 200, body: out };
  };
  const fetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push({ url, atMs: clock.ms, signal: init?.signal });
    const r = (url.origin + url.pathname === BINANCE_KLINES ? handle.binance ?? binanceDefault : handle.coinbase ?? coinbaseDefault)(url);
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r.body ?? { msg: 'nope' }), { status: r.status });
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, requests };
}

function setup(store: ReturnType<typeof memStore>, handle?: Parameters<typeof stubFetch>[1]) {
  const clock = { ms: NOW_SEC * 1000 };
  const { fetch, requests } = stubFetch(clock, handle);
  const logs: string[] = [];
  const sleeps: number[] = [];
  const bf = createBackfill({
    store,
    fetch,
    nowMs: () => clock.ms,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock.ms += ms;
    },
    log: (m) => logs.push(m),
  });
  return { bf, requests, logs, sleeps, clock };
}

describe('backfill helpers', () => {
  it('finds the minutes missing from [from, to]', () => {
    expect(missingMinutes([60, 180], 0, 240)).toEqual([0, 120, 240]);
    expect(missingMinutes([], 0, 120)).toEqual([0, 60, 120]);
    expect(missingMinutes([0, 60], 0, 60)).toEqual([]);
  });

  it('covers missing minutes with as few requests of n minutes as possible', () => {
    expect(planRequests([0, 60, 120, 6000], 3)).toEqual([{ from: 0, to: 120 }, { from: 6000, to: 6000 }]);
    expect(planRequests([0, 60, 120, 180], 3)).toEqual([{ from: 0, to: 120 }, { from: 180, to: 180 }]);
    expect(planRequests([0, 600], 1500)).toEqual([{ from: 0, to: 600 }]);
    expect(planRequests([], 5)).toEqual([]);
  });

  it('maps a Binance kline: taker buy base → buyVol, volume − taker buy → sellVol', () => {
    expect(binanceBar(kline(LAST))).toEqual({ t: LAST, o: 99_995, h: 100_010, l: 99_990, c: 100_000, buyVol: 7.5, sellVol: 5 });
  });

  it('maps a Coinbase candle with no taker split (volumes 0)', () => {
    expect(coinbaseBar(candle(LAST))).toEqual({ t: LAST, o: 99_995, h: 100_010, l: 99_990, c: 100_000, buyVol: 0, sellVol: 0 });
  });
});

describe('createBackfill', () => {
  it('fills the last 25 h of gaps from Binance, 1500 klines per request, at most 2 requests a second', async () => {
    const store = memStore([LAST - 60, LAST - 120]);
    const { bf, requests, logs } = setup(store);
    const res = await bf.run();
    const minutes = (LAST - FIRST) / 60 + 1;
    expect(res).toEqual({ inserted: minutes - 2, binance: minutes - 2, coinbase: 0 });
    expect(store.rows.size).toBe(minutes);
    expect(requests).toHaveLength(Math.ceil(minutes / 1500));
    for (const r of requests) {
      expect(r.url.origin + r.url.pathname).toBe(BINANCE_KLINES);
      expect(r.url.searchParams.get('symbol')).toBe('BTCUSDT');
      expect(r.url.searchParams.get('interval')).toBe('1m');
      expect(r.url.searchParams.get('limit')).toBe('1500');
    }
    for (let i = 1; i < requests.length; i++) expect(requests[i]!.atMs - requests[i - 1]!.atMs).toBeGreaterThanOrEqual(REQUEST_GAP_MS);
    expect(Math.max(...store.rows.keys())).toBe(LAST); // never the forming minute
    expect(Math.min(...store.rows.keys())).toBe(FIRST);
    expect(store.rows.get(LAST - 60)!.buyVol).toBe(1); // existing rows untouched
    expect(store.rows.get(LAST)!.buyVol).toBe(7.5);
    expect(store.coinbase).toEqual([]);
    expect(logs.some((l) => /inserted/.test(l))).toBe(true);
  });

  it('is idempotent: a second run with no gaps makes no requests', async () => {
    const store = memStore();
    const { bf, requests } = setup(store);
    await bf.run();
    const n = requests.length;
    expect(await bf.run()).toEqual({ inserted: 0, binance: 0, coinbase: 0 });
    expect(requests).toHaveLength(n);
  });

  it('covers the chart’s 24 h plus an hour of margin', () => {
    expect(BACKFILL_SEC).toBe(25 * 3600);
  });

  it('only requests the ranges around the gaps', async () => {
    const all = missingMinutes([], FIRST, LAST);
    const store = memStore(all.filter((t) => t !== LAST - 600 && t !== FIRST + 60));
    const { bf, requests } = setup(store);
    expect((await bf.run()).inserted).toBe(2);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url.searchParams.get('startTime')).toBe(String((FIRST + 60) * 1000));
    expect(requests[0]!.url.searchParams.get('endTime')).toBe(String((LAST - 600) * 1000));
  });

  it('falls back to Coinbase when Binance answers 451, logs it once, and remembers', async () => {
    const store = memStore();
    const { bf, requests, logs, clock } = setup(store, { binance: () => ({ status: 451 }) });
    const res = await bf.run();
    const minutes = (LAST - FIRST) / 60 + 1;
    expect(res).toEqual({ inserted: minutes, binance: 0, coinbase: minutes });
    const cb = requests.filter((r) => r.url.origin + r.url.pathname === COINBASE_CANDLES);
    expect(cb).toHaveLength(Math.ceil(minutes / 300));
    expect(cb[0]!.url.searchParams.get('granularity')).toBe('60');
    for (let i = 1; i < requests.length; i++) expect(requests[i]!.atMs - requests[i - 1]!.atMs).toBeGreaterThanOrEqual(REQUEST_GAP_MS);
    expect(store.rows.get(LAST)).toMatchObject({ buyVol: 0, sellVol: 0, c: 100_000 });
    expect(mergeRanges(store.coinbase)).toEqual([{ from: FIRST, to: LAST }]);
    expect(new Set(store.sources)).toEqual(new Set(['coinbase']));
    expect(logs.filter((l) => /Binance/.test(l) && /451/.test(l))).toHaveLength(1);

    // Next hour: Binance is not asked again, and nothing more is logged about it.
    store.rows.delete(LAST);
    clock.ms += 3_600_000;
    const before = requests.length;
    await bf.run();
    expect(requests.slice(before).every((r) => r.url.origin + r.url.pathname === COINBASE_CANDLES)).toBe(true);
    expect(logs.filter((l) => /Binance/.test(l) && /451/.test(l))).toHaveLength(1);
  });

  it('treats 403 like 451', async () => {
    const store = memStore();
    const { bf } = setup(store, { binance: () => ({ status: 403 }) });
    expect((await bf.run()).coinbase).toBeGreaterThan(0);
  });

  it('only 451/403 switch to Coinbase: a reset or 5xx is retried once after 5 s, then the gap waits for the next run', async () => {
    for (const fail of [() => new Error('ECONNRESET'), () => ({ status: 500 }), () => ({ status: 429 }), () => ({ status: 418 })]) {
      const store = memStore();
      const { bf, requests, logs, sleeps } = setup(store, { binance: fail });
      expect(await bf.run()).toEqual({ inserted: 0, binance: 0, coinbase: 0 });
      expect(requests).toHaveLength(2); // the first try and one retry
      expect(requests.every((r) => r.url.origin + r.url.pathname === BINANCE_KLINES)).toBe(true);
      expect(sleeps).toContain(5000);
      expect(logs.some((l) => /Binance klines failed/.test(l) && /next run/.test(l))).toBe(true);
      expect(store.rows.size).toBe(0);
    }
  });

  it('a failure that clears on the retry still fills the gap from Binance', async () => {
    const store = memStore(missingMinutes([], FIRST, LAST).filter((t) => t !== LAST));
    let n = 0;
    const { bf } = setup(store, { binance: (u) => (n++ === 0 ? { status: 503 } : { status: 200, body: [kline(Number(u.searchParams.get('startTime')) / 1000)] }) });
    expect(await bf.run()).toEqual({ inserted: 1, binance: 1, coinbase: 0 });
    expect(store.sources).toEqual(['binance-fut']);
  });

  it('a Binance failure does not make the next run skip Binance', async () => {
    const store = memStore(missingMinutes([], FIRST, LAST).filter((t) => t !== LAST));
    let down = true;
    const { bf, requests } = setup(store, { binance: (u) => (down ? new Error('ETIMEDOUT') : { status: 200, body: [kline(Number(u.searchParams.get('startTime')) / 1000)] }) });
    await bf.run();
    down = false;
    expect(await bf.run()).toEqual({ inserted: 1, binance: 1, coinbase: 0 });
    expect(requests.at(-1)!.url.origin + requests.at(-1)!.url.pathname).toBe(BINANCE_KLINES);
  });

  it('gives every request a 10 s timeout', async () => {
    const store = memStore(missingMinutes([], FIRST, LAST).filter((t) => t !== LAST));
    const { bf, requests } = setup(store);
    await bf.run();
    expect(requests[0]!.signal).toBeInstanceOf(AbortSignal);
  });

  it('labels database errors as such (not as an exchange failure) and rejects the run', async () => {
    const store = memStore();
    store.failInsert = true;
    const { bf, logs } = setup(store);
    await expect(bf.run()).rejects.toThrow(/bars_1m insert failed: connection refused/);
    expect(logs.some((l) => /Binance/.test(l))).toBe(false);
  });

  it('stops the run, without throwing, when Coinbase fails too', async () => {
    const store = memStore();
    const { bf, logs } = setup(store, { binance: () => ({ status: 451 }), coinbase: () => ({ status: 500 }) });
    expect(await bf.run()).toEqual({ inserted: 0, binance: 0, coinbase: 0 });
    expect(logs.some((l) => /Coinbase/.test(l) && /500/.test(l))).toBe(true);
  });

  it('ignores bars outside the requested 25 h or not yet closed', async () => {
    const store = memStore(missingMinutes([], FIRST, LAST).filter((t) => t !== LAST));
    const { bf } = setup(store, { binance: () => ({ status: 200, body: [kline(LAST), kline(LAST + 60), kline(FIRST - 60)] }) });
    expect((await bf.run()).inserted).toBe(1);
    expect(store.rows.has(LAST + 60)).toBe(false);
    expect(store.rows.has(FIRST - 60)).toBe(false);
  });
});

describe('startBackfill', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('runs at start, then hourly; a run in flight makes the next one skip; onDone after each run', async () => {
    expect(BACKFILL_EVERY_MS).toBe(3_600_000);
    const runs: (() => void)[] = [];
    const run = vi.fn(() => new Promise<{ inserted: number; binance: number; coinbase: number }>((res) => runs.push(() => res({ inserted: 3, binance: 3, coinbase: 0 }))));
    const onDone = vi.fn();
    const b = startBackfill({ run }, { onDone, log: () => {} });
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(BACKFILL_EVERY_MS);
    expect(run).toHaveBeenCalledTimes(1); // still running
    runs[0]!();
    await vi.advanceTimersByTimeAsync(0);
    expect(onDone).toHaveBeenCalledWith({ inserted: 3, binance: 3, coinbase: 0 });
    await vi.advanceTimersByTimeAsync(BACKFILL_EVERY_MS);
    expect(run).toHaveBeenCalledTimes(2);
    b.stop();
    await vi.advanceTimersByTimeAsync(BACKFILL_EVERY_MS * 3);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('logs a failed run and keeps going', async () => {
    const logs: string[] = [];
    const run = vi.fn(async () => { throw new Error('db down'); });
    const b = startBackfill({ run }, { log: (m) => logs.push(m) });
    await vi.advanceTimersByTimeAsync(0);
    expect(logs.some((l) => /db down/.test(l))).toBe(true);
    await vi.advanceTimersByTimeAsync(BACKFILL_EVERY_MS);
    expect(run).toHaveBeenCalledTimes(2);
    b.stop();
  });
});

describe.skipIf(!process.env.DATABASE_URL)('dbBackfillStore', () => {
  const MIGRATIONS = join(fileURLToPath(new URL('.', import.meta.url)), '../drizzle');
  const name = `backfilltest_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  let admin: postgres.Sql;
  let sql: postgres.Sql;
  let db: Db;

  beforeAll(async () => {
    admin = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`CREATE SCHEMA ${name}`);
    sql = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => {}, connection: { search_path: name } });
    for (const f of readdirSync(MIGRATIONS).filter((x) => x.endsWith('.sql')).sort()) {
      for (const stmt of readFileSync(join(MIGRATIONS, f), 'utf8').split('--> statement-breakpoint')) if (stmt.trim()) await sql.unsafe(stmt);
    }
    db = drizzle(sql, { schema }) as unknown as Db;
  });
  afterAll(async () => {
    await sql?.end();
    await admin?.unsafe(`DROP SCHEMA IF EXISTS ${name} CASCADE`);
    await admin?.end();
  });

  it('inserts only absent minutes (idempotent) and lists minutes', async () => {
    const store = dbBackfillStore(db);
    const live: BarRow = { t: 600, o: 1, h: 2, l: 0.5, c: 1.5, buyVol: 9, sellVol: 8 };
    expect(await store.insert([live], 'binance-fut', 0)).toEqual([600]);
    const rows = [0, 60, 600].map((t) => binanceBar(kline(t)));
    expect((await store.insert(rows, 'binance-fut', 0)).sort((a, b) => a - b)).toEqual([0, 60]);
    expect(await store.insert(rows, 'binance-fut', 0)).toEqual([]);
    expect(await store.minutes(0, 600)).toEqual([0, 60, 600]);
    expect(await store.minutes(60, 120)).toEqual([60]);
    expect((await recentBars1m(db, 60)).map((b) => [b.t, b.buyVol])).toEqual([[60, 7.5], [600, 9]]);
    const [src] = await sql`SELECT value FROM engine_state WHERE key = ${SOURCES_KEY}`;
    expect(src).toBeUndefined(); // Binance minutes are not listed
  });

  it('marks Coinbase minutes in engine_state in the same transaction, merged, dropping ranges older than the cutoff', async () => {
    const store = dbBackfillStore(db);
    await store.insert([1200, 1260].map((t) => coinbaseBar(candle(t))), 'coinbase', 0);
    await store.insert([1320, 1500].map((t) => coinbaseBar(candle(t))), 'coinbase', 0);
    let [row] = await sql`SELECT value FROM engine_state WHERE key = ${SOURCES_KEY}`;
    expect(row!.value).toEqual({ coinbase: [[1200, 1320], [1500, 1500]] });
    await store.insert([3000].map((t) => coinbaseBar(candle(t))), 'coinbase', 1400);
    [row] = await sql`SELECT value FROM engine_state WHERE key = ${SOURCES_KEY}`;
    expect(row!.value).toEqual({ coinbase: [[1500, 1500], [3000, 3000]] });
    // Nothing new inserted (all present): the ranges are left as they were.
    await store.insert([coinbaseBar(candle(3000))], 'coinbase', 1400);
    [row] = await sql`SELECT value FROM engine_state WHERE key = ${SOURCES_KEY}`;
    expect(row!.value).toEqual({ coinbase: [[1500, 1500], [3000, 3000]] });
    // What the runner reads (main.ts wires it into RunnerRepo.coinbaseMinuteRanges).
    expect(await coinbaseMinuteRanges(db)).toEqual([[1500, 1500], [3000, 3000]]);
  });

  it('coinbaseMinuteRanges: none recorded, or a malformed value, reads as no ranges', async () => {
    await sql`DELETE FROM engine_state WHERE key = ${SOURCES_KEY}`;
    expect(await coinbaseMinuteRanges(db)).toEqual([]);
    await sql`INSERT INTO engine_state (key, value) VALUES (${SOURCES_KEY}, ${JSON.stringify({ coinbase: [[1, 2], 'x', [3]] })}::jsonb)`;
    expect(await coinbaseMinuteRanges(db)).toEqual([[1, 2]]);
  });
});
