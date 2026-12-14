import type { Bar, Venue } from '../src/types';
import type { BookSnapshot, FeatureContext } from '../src/indicators/context';
import { buildContext } from '../src/indicators/context';
import { windowFor } from '../src/window';

/** Deterministic PRNG in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const VENUES: Venue[] = ['binance-fut', 'binance-spot', 'coinbase', 'bybit'];
/** Rough share of BTC taker volume per venue (futures dominate). */
const VENUE_SHARE: Record<Venue, number> = { 'binance-fut': 0.5, 'binance-spot': 0.25, coinbase: 0.15, bybit: 0.1 };

export interface MakeBarsOpts {
  n: number;
  /** price change per second ($) */
  drift: number;
  /** expected taker-buy share of volume, 0..1 */
  buyShare: number;
  seed: number;
  /** per-second price noise stdev ($); 0 gives a flat line when drift is 0 */
  sigma?: number;
  /** BTC traded per second, on average */
  volPerSec?: number;
  t0?: number;
  p0?: number;
}

/** Synthetic 1s bars: random-walk price with drift, taker volume split by venue, occasional whale trades. */
export function makeBars(o: MakeBarsOpts): Bar[] {
  const rnd = mulberry32(o.seed);
  const gauss = (): number => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
  const sigma = o.sigma ?? 3;
  const volPerSec = o.volPerSec ?? 4;
  const t0 = o.t0 ?? 1_765_584_000;
  let p = o.p0 ?? 100_000;
  const out: Bar[] = [];
  for (let i = 0; i < o.n; i++) {
    const open = p;
    const close = open + o.drift + sigma * gauss();
    const h = Math.max(open, close) + 0.5 * sigma * Math.abs(gauss());
    const l = Math.min(open, close) - 0.5 * sigma * Math.abs(gauss());
    const venueDelta = { 'binance-fut': 0, 'binance-spot': 0, coinbase: 0, bybit: 0 } as Record<Venue, number>;
    let buyVol = 0;
    let sellVol = 0;
    for (const v of VENUES) {
      const vol = volPerSec * VENUE_SHARE[v] * (0.5 + rnd());
      const share = Math.min(1, Math.max(0, o.buyShare + 0.15 * gauss()));
      buyVol += vol * share;
      sellVol += vol * (1 - share);
      venueDelta[v] = vol * share - vol * (1 - share);
    }
    let bigBuyVol = 0;
    let bigSellVol = 0;
    if (rnd() < 0.04) {
      const size = 3 + 5 * rnd(); // ≥ $250k at $100k
      if (rnd() < o.buyShare) {
        bigBuyVol = size;
        buyVol += size;
        venueDelta['binance-fut'] += size;
      } else {
        bigSellVol = size;
        sellVol += size;
        venueDelta['binance-fut'] -= size;
      }
    }
    out.push({
      t: t0 + i, o: open, h, l, c: close, buyVol, sellVol,
      trades: 5 + Math.floor(rnd() * 30), bigBuyVol, bigSellVol, venueDelta,
    });
    p = close;
  }
  return out;
}

/** Ten levels per side around mid; bidShare of the resting size sits on the bid. */
export function makeBook(mid: number, bidShare: number, seed: number, tsMs = 0): BookSnapshot {
  const rnd = mulberry32(seed);
  const bids: [number, number][] = [];
  const asks: [number, number][] = [];
  for (let i = 0; i < 10; i++) {
    bids.push([mid - 0.5 - i, 2 * bidShare * (0.5 + rnd())]);
    asks.push([mid + 0.5 + i, 2 * (1 - bidShare) * (0.5 + rnd())]);
  }
  return { bids, asks, tsMs };
}

/** Context at the second after the last bar, inside a 15m window. */
export function contextFor(bars1s: Bar[], book: BookSnapshot | null): FeatureContext {
  const last = bars1s[bars1s.length - 1]!;
  const nowSec = last.t + 1;
  const window = windowFor('15m', last.t);
  const atStart = bars1s.find((b) => b.t >= window.start) ?? last;
  return buildContext({ nowSec, window, modelStrike: atStart.o, bars1s, book, deriv: null });
}

/**
 * Realistic trend scenario: 40 min of chop, then 20 min of a strong move with
 * one-sided taker flow, rising volume and a book leaning the same way.
 * dir 0 gives an hour of flat chop with a balanced book.
 */
export function scenario(dir: 1 | -1 | 0, seed: number): FeatureContext {
  if (dir === 0) {
    const bars = makeBars({ n: 3600, drift: 0, buyShare: 0.5, seed });
    return contextFor(bars, makeBook(bars[bars.length - 1]!.c, 0.5, seed + 7));
  }
  const chop = makeBars({ n: 2400, drift: 0, buyShare: 0.5, seed });
  const end = chop[chop.length - 1]!;
  const trend = makeBars({
    n: 1200, drift: dir * 1.0, buyShare: 0.5 + dir * 0.2, seed: seed + 1,
    volPerSec: 6, t0: end.t + 1, p0: end.c,
  });
  const bars = [...chop, ...trend];
  return contextFor(bars, makeBook(bars[bars.length - 1]!.c, 0.5 + dir * 0.2, seed + 7));
}
