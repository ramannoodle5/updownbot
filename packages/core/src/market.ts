import config from './config';

export type Level = [price: number, size: number];

/**
 * Polymarket taker fee per $1-payout share for crypto Up/Down markets:
 * fee = C * feeRate * p * (1 - p), makers pay 0.
 * Source: https://docs.polymarket.com/trading/fees.md
 */
export function takerFee(price: number): number {
  const m = config.feeModel;
  if (m.kind === 'none') return 0;
  return m.takerRate * price * (1 - price);
}

/** The worth-it edge for a market (per-market override, else the shared minEdge). */
export function minEdgeFor(kind?: '5m' | '15m'): number {
  return (kind && config.minEdgeByKind[kind]) ?? config.minEdge;
}

/** edge = p − ask − fee; passes when edge ≥ minEdge and ask ≤ maxAsk. maxPrice ≤ maxAsk. */
export function worthIt(
  p: number,
  ask: number,
  fee: (price: number) => number = takerFee,
  kind?: '5m' | '15m',
): { edge: number; maxPrice: number; pass: boolean } {
  const feeAmt = fee(ask);
  const edge = p - ask - feeAmt;
  const minEdge = minEdgeFor(kind);
  const maxPrice = Math.min(config.maxAsk, p - feeAmt - minEdge);
  return { edge, maxPrice, pass: ask <= config.maxAsk && edge >= minEdge - 1e-9 };
}

/** Average price of a market buy of `usd` dollars walking asks ascending; null if depth is too thin. */
export function avgFill(asks: Level[], usd: number): { avgPrice: number; shares: number } | null {
  const sorted = [...asks].sort((a, b) => a[0] - b[0]);
  let left = usd;
  let shares = 0;
  for (const [price, size] of sorted) {
    if (left <= 1e-12) break;
    if (!(price > 0) || !(size > 0)) continue;
    const take = Math.min(left, price * size);
    shares += take / price;
    left -= take;
  }
  if (left > 1e-9 || shares <= 0) return null;
  return { avgPrice: usd / shares, shares };
}
