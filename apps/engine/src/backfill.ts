import { and, asc, eq, gte, lte } from 'drizzle-orm';
import type { Db } from './db/client.ts';
import type { BarRow } from './db/repo.ts';
import { bars1m, engineState } from './db/schema.ts';

/**
 * Fills gaps in bars_1m (the chart's history and the runner's 1m warm-up) from exchange candles.
 * Source: Binance USDⓈ-M futures klines, the same market the model is trained on, with the taker
 * buy volume (buyVol) and the rest (sellVol). Where Binance refuses this server (HTTP 451/403, e.g. a
 * US host) it falls back to Coinbase Exchange candles, which have no taker split: those rows keep
 * buyVol = sellVol = 0, and their minutes are listed in engine_state `bars_1m_sources`.
 * Existing rows are never changed (the live engine's own minutes win).
 */

/** How far back gaps are filled: the chart's 24 h plus 1 h of margin (also covers the runner's 5 h 1m warm-up). */
export const BACKFILL_SEC = 25 * 3600;
export const BACKFILL_EVERY_MS = 3_600_000;
/** At most 2 requests a second, to either exchange. */
export const REQUEST_GAP_MS = 500;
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

export interface BackfillStore {
  /** Minute start times already in bars_1m within [from, to], ascending. */
  minutes(from: number, to: number): Promise<number[]>;
  /** Inserts the bars whose minute is absent; returns the minutes actually inserted. */
  insert(bars: BarRow[]): Promise<number[]>;
  /** Records minute ranges filled from Coinbase (no taker split). */
  markCoinbase(ranges: MinuteRange[]): Promise<void>;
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
    const res = await fetchFn(url, { headers: { accept: 'application/json' } });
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
      const to = Math.floor(nowSec / 60) * 60 - 60; // newest closed minute
      const from = Math.floor((nowSec - BACKFILL_SEC) / 60) * 60;
      const keep = (b: BarRow) => b.t >= from && b.t <= to && b.t % 60 === 0 && [b.o, b.h, b.l, b.c].every(Number.isFinite);

      let missing = missingMinutes(await deps.store.minutes(from, to), from, to);
      if (missing.length === 0) return result;

      let binanceFailed = binanceBlocked;
      if (!binanceBlocked) {
        try {
          for (const r of planRequests(missing, BINANCE_LIMIT)) {
            const added = await deps.store.insert((await binance(r)).filter(keep));
            result.binance += added.length;
          }
        } catch (err) {
          binanceFailed = true;
          if (err instanceof HttpError && (err.status === 451 || err.status === 403)) {
            binanceBlocked = true;
            log(`Binance klines refused (HTTP ${err.status}): using Coinbase candles from now on (no taker buy/sell split)`);
          } else {
            log(`Binance klines failed (${errMsg(err)}): using Coinbase candles for the rest of this run`);
          }
        }
      }

      // Coinbase only stands in when Binance refused or failed (not for minutes Binance has no kline for).
      if (binanceFailed) {
        missing = missingMinutes(await deps.store.minutes(from, to), from, to);
        try {
          for (const r of planRequests(missing, COINBASE_LIMIT)) {
            const added = (await deps.store.insert((await coinbase(r)).filter(keep))).sort((x, y) => x - y);
            if (added.length) await deps.store.markCoinbase(toRanges(added));
            result.coinbase += added.length;
          }
        } catch (err) {
          log(`Coinbase candles failed (${errMsg(err)}): retrying next run`);
        }
      }

      result.inserted = result.binance + result.coinbase;
      if (result.inserted) log(`inserted ${result.inserted} 1m bars (${result.binance} Binance, ${result.coinbase} Coinbase)`);
      return result;
    },
  };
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

/** bars_1m via Drizzle: insert-if-absent, and the Coinbase ranges in engine_state. */
export function dbBackfillStore(db: Db): BackfillStore {
  return {
    async minutes(from, to) {
      const rows = await db.select({ t: bars1m.t }).from(bars1m).where(and(gte(bars1m.t, from), lte(bars1m.t, to))).orderBy(asc(bars1m.t));
      return rows.map((r) => r.t);
    },
    async insert(bars) {
      if (bars.length === 0) return [];
      const rows = await db.insert(bars1m).values(bars).onConflictDoNothing().returning({ t: bars1m.t });
      return rows.map((r) => r.t);
    },
    async markCoinbase(ranges) {
      await db.transaction(async (tx) => {
        const cur = await tx.select().from(engineState).where(eq(engineState.key, SOURCES_KEY)).for('update').limit(1);
        const prev = ((cur[0]?.value as { coinbase?: [number, number][] } | undefined)?.coinbase ?? []).map(([f, t]) => ({ from: f, to: t }));
        const value = { coinbase: mergeRanges([...prev, ...ranges]).map((r) => [r.from, r.to]) };
        await tx.insert(engineState).values({ key: SOURCES_KEY, value }).onConflictDoUpdate({ target: engineState.key, set: { value } });
      });
    },
  };
}

/** Stored 1m bars with t >= sinceSec, oldest first (the runner's 1m warm-up). */
export async function recentBars1m(db: Db, sinceSec: number): Promise<BarRow[]> {
  return db.select().from(bars1m).where(gte(bars1m.t, sinceSec)).orderBy(asc(bars1m.t));
}
