import { and, asc, eq, gte, lte } from 'drizzle-orm';
import type { Db } from './db/client.ts';
import type { BarRow } from './db/repo.ts';

export { recentBars1m } from './db/repo.ts';
import { bars1m, engineState } from './db/schema.ts';

/**
 * Fills gaps in bars_1m (the chart's history and the runner's 1m warm-up) from exchange candles.
 * Source: Binance USDⓈ-M futures klines, the same market the model is trained on, with the taker
 * buy volume (buyVol) and the rest (sellVol). Where Binance refuses this server (HTTP 451/403, e.g. a
 * US host) it falls back to Coinbase Exchange candles, which have no taker split: those rows keep
 * buyVol = sellVol = 0, and their minutes are listed in engine_state `bars_1m_sources` (written in
 * the same transaction as the rows). Any other exchange error is retried once after 5 s, then the gap
 * waits for the next run. Existing rows are never changed (the live engine's own minutes win).
 */

/** How far back gaps are filled: the chart's 24 h plus 1 h of margin (also covers the runner's 5 h 1m warm-up). */
export const BACKFILL_SEC = 25 * 3600;
export const BACKFILL_EVERY_MS = 3_600_000;
/** At most 2 requests a second, to either exchange. */
export const REQUEST_GAP_MS = 500;
/** One retry of a failed request (timeout, reset, 429/418/5xx) after this long. */
export const RETRY_MS = 5000;
export const REQUEST_TIMEOUT_MS = 10_000;
/** The newest minutes are left to the engine, which writes each minute as it closes. */
export const ENGINE_MARGIN_SEC = 120;
export const BINANCE_KLINES = 'https://fapi.binance.com/fapi/v1/klines';
export const BINANCE_LIMIT = 1500;
export const COINBASE_CANDLES = 'https://api.exchange.coinbase.com/products/BTC-USD/candles';
export const COINBASE_LIMIT = 300;
/** engine_state key: `{ coinbase: [[fromSec, toSec], …] }`, minute ranges filled from Coinbase. */
export const SOURCES_KEY = 'bars_1m_sources';

/** Inclusive range of minute start times (unix seconds). */
export interface MinuteRange {
  from: number;
  to: number;
}

export interface BackfillResult {
  inserted: number;
  binance: number;
  coinbase: number;
}

export type BarSource = 'binance-fut' | 'coinbase';

export interface BackfillStore {
  /** Minute start times already in bars_1m within [from, to], ascending. */
  minutes(from: number, to: number): Promise<number[]>;
  /**
   * Inserts the bars whose minute is absent; returns the minutes actually inserted. Coinbase minutes
   * are also recorded in engine_state (same transaction), dropping ranges that end before `pruneBeforeSec`.
   */
  insert(bars: BarRow[], source: BarSource, pruneBeforeSec: number): Promise<number[]>;
}

export interface BackfillDeps {
  store: BackfillStore;
  fetch?: typeof globalThis.fetch;
  sleep?: (ms: number) => Promise<void>;
  nowMs?: () => number;
  log?: (msg: string) => void;
}

const errMsg = (err: unknown): string => (err as Error)?.message ?? String(err);

/** Minutes of [from, to] (minute starts) not in `have` (ascending). */
export function missingMinutes(have: readonly number[], from: number, to: number): number[] {
  const got = new Set(have);
  const out: number[] = [];
  for (let t = from; t <= to; t += 60) if (!got.has(t)) out.push(t);
  return out;
}

/** Fewest requests of up to `perRequest` minutes that cover every missing minute (ascending input). */
export function planRequests(missing: readonly number[], perRequest: number): MinuteRange[] {
  const out: MinuteRange[] = [];
  let i = 0;
  while (i < missing.length) {
    const from = missing[i]!;
    const limit = from + (perRequest - 1) * 60;
    let to = from;
    while (i < missing.length && missing[i]! <= limit) to = missing[i++]!;
    out.push({ from, to });
  }
  return out;
}

/** Consecutive minutes → ranges (ascending input). */
export function toRanges(minutes: readonly number[]): MinuteRange[] {
  const out: MinuteRange[] = [];
  for (const t of minutes) {
    const last = out.at(-1);
    if (last && t === last.to + 60) last.to = t;
    else out.push({ from: t, to: t });
  }
  return out;
}

/** Union of minute ranges, adjacent ones joined. */
export function mergeRanges(ranges: readonly MinuteRange[]): MinuteRange[] {
  const sorted = [...ranges].sort((a, b) => a.from - b.from);
  const out: MinuteRange[] = [];
  for (const r of sorted) {
    const last = out.at(-1);
    if (last && r.from <= last.to + 60) last.to = Math.max(last.to, r.to);
    else out.push({ ...r });
  }
  return out;
}

/** [openTimeMs, open, high, low, close, volume, closeTime, quoteVol, trades, takerBuyBase, …] */
export function binanceBar(k: readonly unknown[]): BarRow {
  const volume = Number(k[5]);
  const takerBuy = Number(k[9]);
  return {
    t: Math.floor(Number(k[0]) / 1000),
    o: Number(k[1]), h: Number(k[2]), l: Number(k[3]), c: Number(k[4]),
    buyVol: takerBuy,
    sellVol: Math.max(0, volume - takerBuy),
  };
}

/** [time, low, high, open, close, volume]: no taker side, so both volumes are 0. */
export function coinbaseBar(c: readonly number[]): BarRow {
  return { t: c[0]!, o: c[3]!, h: c[2]!, l: c[1]!, c: c[4]!, buyVol: 0, sellVol: 0 };
}

class HttpError extends Error {
  constructor(readonly status: number, source: string) {
    super(`${source} HTTP ${status}`);
  }
}

const refused = (err: unknown) => err instanceof HttpError && (err.status === 451 || err.status === 403);

/** Wraps store calls so a database failure is reported as one, not as an exchange error. */
async function db<T>(what: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw new Error(`bars_1m ${what} failed: ${errMsg(err)}`);
  }
}

/** One backfill pass over the last BACKFILL_SEC (25 h). `run` never throws on exchange errors. */
export function createBackfill(deps: BackfillDeps): { run(): Promise<BackfillResult> } {
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const nowMs = deps.nowMs ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = deps.log ?? ((m: string) => console.log(`[backfill] ${m}`));
  let lastRequestMs = -Infinity;
  /** Sticky: Binance refused this server (451/403); logged once. */
  let binanceBlocked = false;

  const getJson = async (url: URL, source: string): Promise<unknown> => {
    const wait = lastRequestMs + REQUEST_GAP_MS - nowMs();
    if (wait > 0) await sleep(wait);
    lastRequestMs = nowMs();
    const res = await fetchFn(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!res.ok) throw new HttpError(res.status, source);
    return res.json();
  };

  const binance = (r: MinuteRange): Promise<BarRow[]> => {
    const url = new URL(BINANCE_KLINES);
    url.searchParams.set('symbol', 'BTCUSDT');
    url.searchParams.set('interval', '1m');
    url.searchParams.set('startTime', String(r.from * 1000));
    url.searchParams.set('endTime', String(r.to * 1000));
    url.searchParams.set('limit', String(BINANCE_LIMIT));
    return getJson(url, 'Binance').then((rows) => (rows as unknown[][]).map(binanceBar));
  };

  const coinbase = (r: MinuteRange): Promise<BarRow[]> => {
    const url = new URL(COINBASE_CANDLES);
    url.searchParams.set('granularity', '60');
    url.searchParams.set('start', new Date(r.from * 1000).toISOString());
    url.searchParams.set('end', new Date(r.to * 1000).toISOString());
    return getJson(url, 'Coinbase').then((rows) => (rows as number[][]).map(coinbaseBar));
  };

  return {
    async run() {
      const result: BackfillResult = { inserted: 0, binance: 0, coinbase: 0 };
      const nowSec = Math.floor(nowMs() / 1000);
      const to = Math.floor(nowSec / 60) * 60 - 60 - ENGINE_MARGIN_SEC; // clear of the engine's own minutes
      const from = Math.ceil((nowSec - BACKFILL_SEC) / 60) * 60;
      const keep = (b: BarRow) => b.t >= from && b.t <= to && b.t % 60 === 0 && [b.o, b.h, b.l, b.c].every(Number.isFinite);
      const missingNow = async () => missingMinutes(await db('read', () => deps.store.minutes(from, to)), from, to);

      /** One request with one retry after RETRY_MS; 451/403 are final (no retry). */
      const withRetry = async (get: () => Promise<BarRow[]>): Promise<BarRow[]> => {
        try {
          return await get();
        } catch (err) {
          if (refused(err)) throw err;
          await sleep(RETRY_MS);
          return get();
        }
      };

      let missing = await missingNow();
      if (missing.length === 0) return result;

      if (!binanceBlocked) {
        for (const r of planRequests(missing, BINANCE_LIMIT)) {
          let bars: BarRow[];
          try {
            bars = await withRetry(() => binance(r));
          } catch (err) {
            if (refused(err)) {
              binanceBlocked = true;
              log(`Binance klines refused (${errMsg(err)}): using Coinbase candles from now on (no taker buy/sell split)`);
              break;
            }
            log(`Binance klines failed (${errMsg(err)}): leaving the gap for the next run`);
            return finish(result);
          }
          result.binance += (await db('insert', () => deps.store.insert(bars.filter(keep), 'binance-fut', from))).length;
        }
      }

      if (binanceBlocked) {
        missing = await missingNow();
        for (const r of planRequests(missing, COINBASE_LIMIT)) {
          let bars: BarRow[];
          try {
            bars = await withRetry(() => coinbase(r));
          } catch (err) {
            log(`Coinbase candles failed (${errMsg(err)}): leaving the gap for the next run`);
            break;
          }
          result.coinbase += (await db('insert', () => deps.store.insert(bars.filter(keep), 'coinbase', from))).length;
        }
      }

      return finish(result);
    },
  };

  function finish(result: BackfillResult): BackfillResult {
    result.inserted = result.binance + result.coinbase;
    if (result.inserted) log(`inserted ${result.inserted} 1m bars (${result.binance} Binance, ${result.coinbase} Coinbase)`);
    return result;
  }
}

/**
 * Runs the backfill once at start, then hourly. Failures are logged and retried at the next run; a
 * run still in flight makes the next one skip. `onDone` gets each finished run's counts.
 */
export function startBackfill(
  backfill: { run(): Promise<BackfillResult> },
  opts: { onDone?: (r: BackfillResult) => void; log?: (msg: string) => void } = {},
): { stop(): void } {
  const log = opts.log ?? ((m: string) => console.error(`[backfill] ${m}`));
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const r = await backfill.run();
      opts.onDone?.(r);
    } catch (err) {
      log(`run failed: ${errMsg(err)}`);
    } finally {
      running = false;
    }
  };
  const first = setTimeout(() => void tick(), 0);
  const timer = setInterval(() => void tick(), BACKFILL_EVERY_MS);
  return {
    stop() {
      clearTimeout(first);
      clearInterval(timer);
    },
  };
}

/**
 * The minute ranges [fromSec, toSec] (inclusive minute starts) filled from Coinbase, from engine_state
 * `bars_1m_sources`: the runner keeps those minutes chart-only (RunnerRepo.coinbaseMinuteRanges).
 */
export async function coinbaseMinuteRanges(database: Db): Promise<[number, number][]> {
  const [row] = await database.select().from(engineState).where(eq(engineState.key, SOURCES_KEY)).limit(1);
  const list = (row?.value as { coinbase?: unknown } | undefined)?.coinbase;
  if (!Array.isArray(list)) return [];
  return list.filter((r): r is [number, number] => Array.isArray(r) && r.length === 2 && r.every((x) => Number.isFinite(x)));
}

/**
 * bars_1m via Drizzle: insert-if-absent. Coinbase minutes are listed in engine_state
 * `bars_1m_sources` in the same transaction (merged ranges; ranges ending before the cutoff dropped).
 */
export function dbBackfillStore(database: Db): BackfillStore {
  return {
    async minutes(from, to) {
      const rows = await database.select({ t: bars1m.t }).from(bars1m).where(and(gte(bars1m.t, from), lte(bars1m.t, to))).orderBy(asc(bars1m.t));
      return rows.map((r) => r.t);
    },
    async insert(bars, source, pruneBeforeSec) {
      if (bars.length === 0) return [];
      return database.transaction(async (tx) => {
        const added = (await tx.insert(bars1m).values(bars).onConflictDoNothing().returning({ t: bars1m.t })).map((r) => r.t);
        if (source !== 'coinbase' || added.length === 0) return added;
        const cur = await tx.select().from(engineState).where(eq(engineState.key, SOURCES_KEY)).for('update').limit(1);
        const prev = ((cur[0]?.value as { coinbase?: [number, number][] } | undefined)?.coinbase ?? []).map(([f, t]) => ({ from: f, to: t }));
        const merged = mergeRanges([...prev, ...toRanges(added.sort((a, b) => a - b))]).filter((r) => r.to >= pruneBeforeSec);
        const value = { coinbase: merged.map((r) => [r.from, r.to]) };
        await tx.insert(engineState).values({ key: SOURCES_KEY, value }).onConflictDoUpdate({ target: engineState.key, set: { value } });
        return added;
      });
    },
  };
}
