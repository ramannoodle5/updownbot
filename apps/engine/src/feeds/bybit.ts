import type { Trade } from '@dexup/core';
import { z } from 'zod';

/**
 * Bybit v5 `publicTrade.{symbol}` parser. `S` is documented as "Side of taker"
 * (https://bybit-exchange.github.io/docs/v5/websocket/public/trade, checked 2026-12-14).
 */

const pos = z.string().transform(Number).pipe(z.number().positive());

const message = z.object({
  topic: z.string().startsWith('publicTrade.'),
  data: z.array(
    z.object({
      T: z.number().int(),
      S: z.enum(['Buy', 'Sell']),
      v: pos,
      p: pos,
      i: z.string().min(1),
    }),
  ),
});

/** Returns [] for op responses (subscribe/pong) or on shape mismatch. */
export function parseBybitTrade(msg: unknown): Trade[] {
  const r = message.safeParse(msg);
  if (!r.success) return [];
  return r.data.data.map((t) => ({
    venue: 'bybit',
    id: t.i,
    tsMs: t.T,
    price: t.p,
    size: t.v,
    side: t.S === 'Buy' ? 'buy' : 'sell',
  }));
}
