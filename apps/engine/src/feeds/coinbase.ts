import type { Trade } from '@dexup/core';
import { z } from 'zod';

/**
 * Coinbase Advanced Trade `market_trades` parser.
 *
 * `side` is the MAKER side, so the taker side is the opposite. Verified 2026-12-14:
 * - Docs: https://docs.cdp.coinbase.com/api-reference/advanced-trade-api/websocket/market-trades
 *   describes `side` as "The maker's side of the trade."
 * - Live check (25 s of BTC-USD vs the `ticker` best bid/ask): 103/103 `SELL` prints were at
 *   the ask (a taker lifted the offer) and 76/79 `BUY` prints were at the bid.
 */

const pos = z.string().transform(Number).pipe(z.number().positive());

const trade = z.object({
  trade_id: z.string().min(1),
  price: pos,
  size: pos,
  time: z.string().transform((s) => Date.parse(s)).pipe(z.number()),
  side: z.enum(['BUY', 'SELL']),
});

const message = z.object({
  channel: z.literal('market_trades'),
  events: z.array(z.object({ type: z.enum(['snapshot', 'update']), trades: z.array(trade) })),
});

/** Returns [] for other channels or on shape mismatch. Snapshot trades are returned too (the aggregator dedupes). */
export function parseCoinbaseMatch(msg: unknown): Trade[] {
  const r = message.safeParse(msg);
  if (!r.success) return [];
  return r.data.events.flatMap((e) =>
    e.trades.map((t): Trade => ({
      venue: 'coinbase',
      id: t.trade_id,
      tsMs: t.time,
      price: t.price,
      size: t.size,
      side: t.side === 'SELL' ? 'buy' : 'sell',
    })),
  );
}
