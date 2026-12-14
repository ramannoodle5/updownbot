import { resample } from '../bars';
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
 * up to nowSec - 1 (expected ≥ 900), so the last 15s/1m bar may be partial (expected ≥ 300 1m bars).
 */
export interface FeatureContext {
  nowSec: number;
  window: MarketWindow;
  priceToBeat: number;
  bars1s: Bar[];
  bars15s: Bar[];
  bars1m: Bar[];
  book: BookSnapshot | null;
  deriv: DerivSnapshot | null;
}

export function buildContext(args: {
  nowSec: number;
  window: MarketWindow;
  priceToBeat: number;
  bars1s: Bar[];
  book: BookSnapshot | null;
  deriv: DerivSnapshot | null;
}): FeatureContext {
  return {
    ...args,
    bars15s: resample(args.bars1s, 15),
    bars1m: resample(args.bars1s, 60),
  };
}
