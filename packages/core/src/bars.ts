import config from './config';
import type { Bar, Trade, Venue } from './types';

export type { Bar, Trade, Venue } from './types';

const VENUES: Venue[] = ['binance-fut', 'binance-spot', 'coinbase', 'bybit'];
const DEDUPE_WINDOW_SEC = 120;

const zeroDelta = (): Record<Venue, number> => ({
  'binance-fut': 0,
  'binance-spot': 0,
  coinbase: 0,
  bybit: 0,
});

/** Where a closed bar's OHLC came from: the price venue, or every venue (fallback). */
export type PriceSource = Venue | 'all';

export interface BarAggregatorOptions {
  /**
   * Take OHLC from this venue's trades only while it is fresh (volume and flow still come from
   * every venue). The model is trained on Binance-futures prices, so live passes 'binance-fut'.
   */
  priceVenue?: Venue;
  /**
   * Freshness, judged on exchange time only: second t is priced from the venue while its newest
   * trade at or before t is at most this old at the end of t ((t+1)·1000 − tsMs). Default staleFeedMs.
   */
  staleMs?: number;
  /** Called on the first closed bar and whenever the price source changes. */
  onPriceSource?: (source: PriceSource, t: number) => void;
}

interface Ohlc {
  o: number;
  h: number;
  l: number;
  c: number;
  lastMs: number;
}

/** Aggregates raw trades into closed 1-second bars. */
export class BarAggregator {
  /** Trades ignored because their second was already closed. */
  lateCount = 0;

  private open = new Map<number, Bar>();
  private seen = new Map<string, number>(); // key -> trade second
  /** Next second to emit; null until the first trade. */
  private nextSec: number | null = null;
  private lastClose = 0;
  /** Price-venue OHLC per open second, its last close and newest trade time (exchange ms). */
  private venueOpen = new Map<number, Ohlc>();
  private venueClose = NaN;
  private venueLastMs = -Infinity;
  private source: PriceSource | null = null;

  constructor(private readonly opts: BarAggregatorOptions = {}) {}

  add(trade: Trade): void {
    const key = `${trade.venue}:${trade.id}`;
    if (this.seen.has(key)) return;
    const sec = Math.floor(trade.tsMs / 1000);
    // Recorded before the late check, so a late trade delivered again (a replay) is counted once.
    this.seen.set(key, sec);
    if (this.nextSec !== null && sec < this.nextSec) {
      this.lateCount++;
      return;
    }
    if (this.nextSec === null) this.nextSec = sec;

    if (trade.venue === this.opts.priceVenue) {
      const v = this.venueOpen.get(sec);
      if (!v) this.venueOpen.set(sec, { o: trade.price, h: trade.price, l: trade.price, c: trade.price, lastMs: trade.tsMs });
      else {
        v.h = Math.max(v.h, trade.price);
        v.l = Math.min(v.l, trade.price);
        v.c = trade.price;
        v.lastMs = Math.max(v.lastMs, trade.tsMs);
      }
    }

    let bar = this.open.get(sec);
    if (!bar) {
      bar = {
        t: sec, o: trade.price, h: trade.price, l: trade.price, c: trade.price,
        buyVol: 0, sellVol: 0, trades: 0, bigBuyVol: 0, bigSellVol: 0,
        venueDelta: zeroDelta(),
      };
      this.open.set(sec, bar);
    }
    bar.h = Math.max(bar.h, trade.price);
    bar.l = Math.min(bar.l, trade.price);
    bar.c = trade.price;
    bar.trades++;
    const big = trade.price * trade.size >= config.bigTradeUsd;
    if (trade.side === 'buy') {
      bar.buyVol += trade.size;
      if (big) bar.bigBuyVol += trade.size;
      bar.venueDelta[trade.venue] += trade.size;
    } else {
      bar.sellVol += trade.size;
      if (big) bar.bigSellVol += trade.size;
      bar.venueDelta[trade.venue] -= trade.size;
    }
  }

  /** Closes and returns every bar with t < tsSec. */
  closeUpTo(tsSec: number): Bar[] {
    const out: Bar[] = [];
    if (this.nextSec === null) return out;
    for (let t = this.nextSec; t < tsSec; t++) {
      let bar = this.open.get(t);
      if (bar) {
        this.open.delete(t);
        this.lastClose = bar.c;
      } else {
        const p = this.lastClose;
        bar = {
          t, o: p, h: p, l: p, c: p,
          buyVol: 0, sellVol: 0, trades: 0, bigBuyVol: 0, bigSellVol: 0,
          venueDelta: zeroDelta(),
        };
      }
      if (this.opts.priceVenue) this.priceFromVenue(bar);
      out.push(bar);
      this.nextSec = t + 1;
    }
    const cutoff = tsSec - DEDUPE_WINDOW_SEC;
    for (const [k, s] of this.seen) if (s < cutoff) this.seen.delete(k);
    return out;
  }

  /** Overwrites the bar's OHLC with the price venue's while it is fresh (see BarAggregatorOptions). */
  private priceFromVenue(bar: Bar): void {
    const v = this.venueOpen.get(bar.t);
    if (v) {
      this.venueOpen.delete(bar.t);
      this.venueClose = v.c;
      this.venueLastMs = Math.max(this.venueLastMs, v.lastMs);
    }
    const staleMs = this.opts.staleMs ?? config.staleFeedMs;
    const fresh = this.venueLastMs >= (bar.t + 1) * 1000 - staleMs;
    if (fresh) {
      const p = this.venueClose;
      bar.o = v ? v.o : p;
      bar.h = v ? v.h : p;
      bar.l = v ? v.l : p;
      bar.c = v ? v.c : p;
    }
    const source: PriceSource = fresh ? this.opts.priceVenue! : 'all';
    if (source !== this.source) {
      this.source = source;
      this.opts.onPriceSource?.(source, bar.t);
    }
  }
}

/** Merge 1s bars into `sec`-second bars aligned to multiples of `sec`. */
export function resample(bars: Bar[], sec: 15 | 60): Bar[] {
  const out: Bar[] = [];
  let cur: Bar | null = null;
  for (const b of bars) {
    const t = Math.floor(b.t / sec) * sec;
    if (!cur || cur.t !== t) {
      cur = {
        t, o: b.o, h: b.h, l: b.l, c: b.c,
        buyVol: 0, sellVol: 0, trades: 0, bigBuyVol: 0, bigSellVol: 0,
        venueDelta: zeroDelta(),
      };
      out.push(cur);
    }
    cur.h = Math.max(cur.h, b.h);
    cur.l = Math.min(cur.l, b.l);
    cur.c = b.c;
    cur.buyVol += b.buyVol;
    cur.sellVol += b.sellVol;
    cur.trades += b.trades;
    cur.bigBuyVol += b.bigBuyVol;
    cur.bigSellVol += b.bigSellVol;
    for (const v of VENUES) cur.venueDelta[v] += b.venueDelta[v];
  }
  return out;
}

/** Mean close over bars with t in [atSec-60, atSec); null if fewer than 30 bars. */
export function twap60(bars1s: Bar[], atSec: number): number | null {
  let sum = 0;
  let n = 0;
  for (const b of bars1s) {
    if (b.t >= atSec - 60 && b.t < atSec) {
      sum += b.c;
      n++;
    }
  }
  return n < 30 ? null : sum / n;
}

/** 1m bars the indicators expect (spec: ≥ 300). */
export const HISTORY_1M_BARS = 300;

/**
 * The 1m series for the indicators: stored 1m bars (e.g. backfilled from exchange klines) under the
 * 1m bars built from the live 1s bars `live1s`. A live minute wins on the same minute when the 1s
 * bars cover all 60 of its seconds; a live minute with less coverage (the first after a restart, or
 * one with a hole) gives way to a stored full minute. A partial live minute without a stored one
 * stays (e.g. the minute still forming). Stored minutes that had not closed by `nowSec` are dropped
 * (no lookahead). Keeps the newest 300 minutes, or every live minute if live alone has more.
 */
export function withHistory1m(history: readonly Bar[], live1s: readonly Bar[], nowSec: number): Bar[] {
  const live1m = resample(live1s as Bar[], 60);
  if (history.length === 0) return live1m;
  const stored = new Map<number, Bar>();
  for (const b of history) if (b.t + 60 <= nowSec) stored.set(b.t, b);
  const covered = new Map<number, number>();
  for (const b of live1s) {
    const m = Math.floor(b.t / 60) * 60;
    covered.set(m, (covered.get(m) ?? 0) + 1);
  }
  const live = live1m.filter((b) => (covered.get(b.t) ?? 0) >= 60 || !stored.has(b.t));
  for (const b of live) stored.delete(b.t);
  const out = [...stored.values(), ...live].sort((a, b) => a.t - b.t);
  return out.slice(-Math.max(HISTORY_1M_BARS, live.length));
}

/** Fewest contiguous stored minutes worth passing to the model (review ruling). */
export const MIN_HISTORY_RUN_1M = 60;

/**
 * The stored minutes the model may see. The model is trained on Binance-futures prices, so minutes
 * not from Binance futures or the engine itself are dropped: Coinbase-filled minutes (stored with
 * no taker split, buyVol = sellVol = 0) and any minute `excluded(t)` says came from elsewhere. Of
 * what remains, only the newest contiguous run is kept, and none if it is shorter than
 * MIN_HISTORY_RUN_1M minutes. Input sorted by t.
 */
export function modelHistory1m(history: readonly Bar[], excluded: (t: number) => boolean = () => false): Bar[] {
  const ok = history.filter((b) => b.buyVol + b.sellVol > 0 && !excluded(b.t));
  let i = ok.length - 1;
  while (i > 0 && ok[i]!.t - ok[i - 1]!.t === 60) i--;
  const run = ok.slice(Math.max(0, i));
  return run.length >= MIN_HISTORY_RUN_1M ? run : [];
}
