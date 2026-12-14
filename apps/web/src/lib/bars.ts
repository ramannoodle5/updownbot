/**
 * Chart candles for every interval (browser-safe). 1s and 15s come from the gateway's live 1s bars
 * (its snapshot holds 900 s). 1m and up load the last 24 h from /api/bars (bars_1m aggregated in
 * Postgres), then the live 1s bars are folded into the current candle.
 */

export const CHART_INTERVALS = ['1s', '15s', '1m', '5m', '15m', '1h'] as const;
export type ChartInterval = (typeof CHART_INTERVALS)[number];
export const DEFAULT_INTERVAL: ChartInterval = '1m';

export const INTERVAL_SEC: Record<ChartInterval, number> = { '1s': 1, '15s': 15, '1m': 60, '5m': 300, '15m': 900, '1h': 3600 };

/** Intervals with stored history (/api/bars). */
export const HISTORY_INTERVALS = ['1m', '5m', '15m', '1h'] as const;
export type HistoryInterval = (typeof HISTORY_INTERVALS)[number];

export function isHistoryInterval(v: unknown): v is HistoryInterval {
  return (HISTORY_INTERVALS as readonly unknown[]).includes(v);
}

/** The chart never shows more than the last 24 hours. */
export const HISTORY_SEC = 24 * 3600;
/** 24 h of 1m candles: the most /api/bars returns. */
export const MAX_BARS_LIMIT = HISTORY_SEC / 60;

export function candlesIn24h(interval: HistoryInterval): number {
  return HISTORY_SEC / INTERVAL_SEC[interval];
}

/** Seconds /api/bars may be cached: ~5 s for 1m, longer for larger candles (well under the 900 s live buffer). */
export function barsCacheSec(interval: HistoryInterval): number {
  return { '1m': 5, '5m': 15, '15m': 30, '1h': 60 }[interval];
}

/** `?interval=1m|5m|15m|1h&limit=n` → limit defaults to (and is capped at) 24 h of candles. */
export function parseBarsQuery(sp: URLSearchParams): { interval: HistoryInterval; limit: number } | null {
  const interval = sp.get('interval');
  if (!isHistoryInterval(interval)) return null;
  const max = candlesIn24h(interval);
  const raw = sp.get('limit');
  const n = raw === null || raw === '' ? NaN : Math.floor(Number(raw));
  const limit = Number.isFinite(n) ? Math.min(max, Math.max(1, n)) : max;
  return { interval, limit };
}

/** A candle: start time (unix s), prices, taker buy/sell volume. */
export interface OHLCV {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  buyVol: number;
  sellVol: number;
}

/** /api/bars: candles oldest first; `through` = end of the newest stored minute (null: no data). */
export interface BarsHistory {
  interval: HistoryInterval;
  bars: OHLCV[];
  through: number | null;
}

const plain = (b: OHLCV, t: number): OHLCV => ({ t, o: b.o, h: b.h, l: b.l, c: b.c, buyVol: b.buyVol, sellVol: b.sellVol });

/**
 * Folds a finer bar into `sec` candles: updates the current candle, or opens the next one. A bar
 * older than the current candle is ignored (same array back). Returns a new array (newest `cap` kept).
 */
export function foldInto(bars: readonly OHLCV[], b: OHLCV, sec: number, cap = Infinity): OHLCV[] {
  const t = Math.floor(b.t / sec) * sec;
  const last = bars.at(-1);
  if (last && t < last.t) return bars as OHLCV[];
  let out: OHLCV[];
  if (last && t === last.t) {
    out = bars.slice(0, -1);
    out.push({
      t, o: last.o, h: Math.max(last.h, b.h), l: Math.min(last.l, b.l), c: b.c,
      buyVol: last.buyVol + b.buyVol, sellVol: last.sellVol + b.sellVol,
    });
  } else {
    out = [...bars, plain(b, t)];
  }
  return out.length > cap ? out.slice(-cap) : out;
}

/** Any candle size from finer bars (oldest first). */
export function resampleTo(bars: readonly OHLCV[], sec: number): OHLCV[] {
  const out: OHLCV[] = [];
  for (const b of bars) {
    const t = Math.floor(b.t / sec) * sec;
    const last = out.at(-1);
    if (last && last.t === t) {
      last.h = Math.max(last.h, b.h);
      last.l = Math.min(last.l, b.l);
      last.c = b.c;
      last.buyVol += b.buyVol;
      last.sellVol += b.sellVol;
    } else if (!last || t > last.t) {
      out.push(plain(b, t));
    }
  }
  return out;
}

/**
 * History plus the live 1s bars it does not cover yet (t >= through). Copies the array once and
 * folds into its tail in place; a history candle is copied before it is changed (never mutated).
 */
export function withLive(history: readonly OHLCV[], live1s: readonly OHLCV[], sec: number, through: number): OHLCV[] {
  const out = history.slice();
  let ownTail = false; // out's last candle is ours to mutate (not a history object)
  for (const b of live1s) {
    if (b.t < through) continue;
    const t = Math.floor(b.t / sec) * sec;
    const last = out.at(-1);
    if (last && t < last.t) continue;
    if (last && t === last.t) {
      const c = ownTail ? last : (out[out.length - 1] = { ...last });
      ownTail = true;
      c.h = Math.max(c.h, b.h);
      c.l = Math.min(c.l, b.l);
      c.c = b.c;
      c.buyVol += b.buyVol;
      c.sellVol += b.sellVol;
    } else {
      out.push(plain(b, t));
      ownTail = true;
    }
  }
  return out;
}

export interface LiveBars {
  bars1s: OHLCV[];
  bars15s: OHLCV[];
  bars1m: OHLCV[];
}

/**
 * The candles to draw. 1s/15s: the socket's. 1m and up: stored history plus live 1s bars, at most 24 h;
 * without history (no database, or the request failed) the socket's real 1m bars, resampled.
 */
export function chartBars(interval: ChartInterval, live: LiveBars, history: BarsHistory | null): OHLCV[] {
  if (interval === '1s') return live.bars1s;
  if (interval === '15s') return live.bars15s;
  const sec = INTERVAL_SEC[interval];
  const n = candlesIn24h(interval);
  if (!history || history.through === null || history.bars.length === 0) return resampleTo(live.bars1m, sec).slice(-n);
  return withLive(history.bars, live.bars1s, sec, history.through).slice(-n);
}

/** localStorage key for the chosen interval. */
export const INTERVAL_KEY = 'dexup.chartInterval';

interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

/** A stored interval, or the default (1m) when it is missing or unknown. */
export function parseInterval(v: string | null | undefined): ChartInterval {
  return (CHART_INTERVALS as readonly string[]).includes(v ?? '') ? (v as ChartInterval) : DEFAULT_INTERVAL;
}

export function loadInterval(storage: KV | null | undefined): ChartInterval {
  try {
    return parseInterval(storage?.getItem(INTERVAL_KEY));
  } catch {
    return DEFAULT_INTERVAL;
  }
}

export function saveInterval(storage: KV | null | undefined, v: ChartInterval): void {
  try {
    storage?.setItem(INTERVAL_KEY, v);
  } catch {
    // private mode or storage full: the choice just isn't remembered
  }
}

/**
 * A tiny in-process cache: one load per key per TTL, shared by concurrent callers; failures are not
 * kept, and expired entries are dropped on every access.
 */
export function createTtlCache<T>(now: () => number = Date.now) {
  const entries = new Map<string, { until: number; value: Promise<T> }>();
  return {
    size: () => entries.size,
    get(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
      const at = now();
      for (const [k, e] of entries) if (at >= e.until) entries.delete(k);
      const hit = entries.get(key);
      if (hit) return hit.value;
      const value = load();
      entries.set(key, { until: now() + ttlMs, value });
      value.catch(() => {
        if (entries.get(key)?.value === value) entries.delete(key);
      });
      return value;
    },
  };
}
