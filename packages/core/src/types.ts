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

/** Placeholder; fleshed out in Task 8 (scalp shadow). */
export interface ScalpRule {
  id: string;
  [key: string]: unknown;
}

/** Placeholder; fleshed out in Task 6 (fee model). */
export interface FeeModel {
  [key: string]: unknown;
}
