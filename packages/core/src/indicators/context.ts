import { resample, withHistory1m } from '../bars';
import type { Bar, MarketWindow } from '../types';

export type Group = 'flow' | 'trend' | 'momentum' | 'vol';

/** Exchange order book, [price, size] per level, best level first. */
export interface BookSnapshot {
  bids: [number, number][];
  asks: [number, number][];
  tsMs: number;
}

export interface DerivSnapshot {
  oi: number[];
  funding: number;
  liqBuyUsd60s: number;
  liqSellUsd60s: number;
}

/**
 * Everything an indicator may read. Bars are newest last; 1s bars are closed bars
 * up to nowSec - 1 (later bars are dropped by buildContext; expected ≥ 900), so the last 15s/1m bar may be partial (expected ≥ 300 1m bars).
 */
export interface FeatureContext {
  nowSec: number;
  window: MarketWindow;
  /**
   * The model's strike for distZ: the Binance-futures twap60 at the window start, as in training.
   * Never the Chainlink price to beat, which is only displayed and used for settlement.
   */
  modelStrike: number;
  bars1s: Bar[];
  bars15s: Bar[];
  bars1m: Bar[];
  book: BookSnapshot | null;
  deriv: DerivSnapshot | null;
}

/**
 * The feature context for one evaluation. Live and the backtest both call this, but some
 * differences from training remain:
 * - bars1m length: training sees 300 or 301 minutes (WARMUP_SEC of 1s bars, the last minute may be
 *   partial); live sees up to ~310 (300 stored plus the live minutes, or more live minutes once the
 *   1s buffer holds more than 5 h).
 * - Volume and flow: backfilled minutes carry Binance-futures volume only (klines), live minutes
 *   carry all-venue volume, and training bars are futures-plus-spot. Prices are futures in all three
 *   while futures are fresh (live falls back to all-venue prices while they are stale).
 * - Missing minutes: stored history may have holes (pass it through modelHistory1m first, which
 *   keeps the newest contiguous futures run of ≥ 60 minutes or nothing), and the engine does not store
 *   minutes it saw only part of, so a 1m series can skip minutes where training never does.
 */
export function buildContext(args: {
  nowSec: number;
  window: MarketWindow;
  modelStrike: number;
  bars1s: Bar[];
  book: BookSnapshot | null;
  deriv: DerivSnapshot | null;
  /**
   * Stored closed 1m bars (bars_1m: Binance-futures klines and the engine's own minutes, already
   * filtered by modelHistory1m) so the 1m indicators are not blind for hours after a restart. Live
   * minutes fully covered by bars1s override them; see withHistory1m.
   */
  bars1mHistory?: readonly Bar[];
}): FeatureContext {
  // No lookahead: only bars that closed before nowSec may be seen.
  const n = args.bars1s.length;
  const bars1s = n && args.bars1s[n - 1]!.t >= args.nowSec ? args.bars1s.filter((b) => b.t < args.nowSec) : args.bars1s;
  const { bars1mHistory, ...rest } = args;
  return {
    ...rest,
    bars1s,
    bars15s: resample(bars1s, 15),
    bars1m: bars1mHistory?.length ? withHistory1m(bars1mHistory, bars1s, args.nowSec) : resample(bars1s, 60),
  };
}
