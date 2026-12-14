export type MarketKind = '5m' | '15m';

/** Unix seconds. */
export interface MarketWindow {
  kind: MarketKind;
  start: number;
  end: number;
  slug: string;
}

export type Venue = 'binance' | 'coinbase' | 'bybit' | 'deriv';

export interface Trade {
  venue: Venue;
  tradeId: string;
  /** ms epoch */
  ts: number;
  price: number;
  /** base-asset quantity */
  qty: number;
  side: 'buy' | 'sell';
}

export interface Bar {
  /** bar open time, unix seconds */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

/** Placeholder; fleshed out in Task 8 (scalp shadow). */
export interface ScalpRule {
  id: string;
  [key: string]: unknown;
}

/** Placeholder; fleshed out in Task 6 (fee model). */
export interface FeeModel {
  [key: string]: unknown;
}
