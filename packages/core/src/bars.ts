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

/** Aggregates raw trades into closed 1-second bars. */
export class BarAggregator {
  /** Trades ignored because their second was already closed. */
  lateCount = 0;

  private open = new Map<number, Bar>();
  private seen = new Map<string, number>(); // key -> trade second
  /** Next second to emit; null until the first trade. */
  private nextSec: number | null = null;
  private lastClose = 0;

  add(trade: Trade): void {
    const key = `${trade.venue}:${trade.id}`;
    if (this.seen.has(key)) return;
    const sec = Math.floor(trade.tsMs / 1000);
    if (this.nextSec !== null && sec < this.nextSec) {
      this.lateCount++;
      return;
    }
    this.seen.set(key, sec);
    if (this.nextSec === null) this.nextSec = sec;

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
      const bar = this.open.get(t);
      if (bar) {
        this.open.delete(t);
        this.lastClose = bar.c;
        out.push(bar);
      } else {
        const p = this.lastClose;
        out.push({
          t, o: p, h: p, l: p, c: p,
          buyVol: 0, sellVol: 0, trades: 0, bigBuyVol: 0, bigSellVol: 0,
          venueDelta: zeroDelta(),
        });
      }
      this.nextSec = t + 1;
    }
    const cutoff = tsSec - DEDUPE_WINDOW_SEC;
    for (const [k, s] of this.seen) if (s < cutoff) this.seen.delete(k);
    return out;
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
 * 1m bars built from live 1s bars. Live minutes win on the same minute, except a first live minute
 * the 1s buffer only saw part of (`live1sStartSec` falls inside it), where a stored full minute is
 * better. Stored minutes that had not closed by `nowSec` are dropped (no lookahead). Keeps the newest
 * 300 minutes, or every live minute if live alone has more. No history: `live1m` is returned as is.
 */
export function withHistory1m(history: readonly Bar[], live1m: Bar[], live1sStartSec: number | null, nowSec: number): Bar[] {
  if (history.length === 0) return live1m;
  const stored = new Map<number, Bar>();
  for (const b of history) if (b.t + 60 <= nowSec) stored.set(b.t, b);
  let live = live1m;
  const first = live[0];
  if (first && live1sStartSec !== null && live1sStartSec > first.t && stored.has(first.t)) live = live.slice(1);
  for (const b of live) stored.delete(b.t);
  const out = [...stored.values(), ...live].sort((a, b) => a.t - b.t);
  return out.slice(-Math.max(HISTORY_1M_BARS, live.length));
}
