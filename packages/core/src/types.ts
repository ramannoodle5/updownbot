export type MarketKind = '5m' | '15m';

/** Unix seconds. */
export interface MarketWindow {
  kind: MarketKind;
  start: number;
  end: number;
  slug: string;
}

export type Venue = 'binance-fut' | 'binance-spot' | 'coinbase' | 'bybit';

export interface Trade {
  venue: Venue;
  id: string;
  /** ms epoch */
  tsMs: number;
  price: number;
  /** base-asset (BTC) size */
  size: number;
  /** taker side */
  side: 'buy' | 'sell';
  /**
   * A history replay (Coinbase's snapshot on (re)connect), not a live print. Aggregated and deduped
   * like any trade, but never counted toward the late-trade ratio: its seconds are usually closed.
   */
  replay?: boolean;
}

export interface Bar {
  /** bar start, unix seconds */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  buyVol: number;
  sellVol: number;
  trades: number;
  bigBuyVol: number;
  bigSellVol: number;
  /** buy size minus sell size per venue */
  venueDelta: Record<Venue, number>;
}

export interface ScalpRule {
  id: string;
  kind: MarketKind;
  /** take-profit distance above entry (price units) */
  tp: number;
  /** stop-loss distance below entry (price units) */
  sl: number;
  maxHoldSec: number;
}

export type FeeModel = { kind: 'none' } | { kind: 'polymarket-crypto'; takerRate: number };
