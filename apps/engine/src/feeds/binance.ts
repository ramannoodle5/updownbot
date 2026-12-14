import type { BookSnapshot, Trade } from '@dexup/core';
import { z } from 'zod';

/**
 * Binance market-data parsers (verified 2026-12-14 against developers.binance.com and
 * github.com/binance/binance-spot-api-docs web-socket-streams.md).
 *
 * aggTrade `m` = "is the buyer the market maker". m === true means the seller was the
 * aggressor, so the TAKER side is SELL.
 */

const num = z.string().transform(Number).pipe(z.number());
const pos = z.string().transform(Number).pipe(z.number().positive());
const level = z.tuple([pos, num.pipe(z.number().nonnegative())]);

const aggTrade = z.object({
  e: z.literal('aggTrade'),
  a: z.number().int(),
  p: pos,
  q: pos,
  T: z.number().int(),
  m: z.boolean(),
});

export function parseBinanceAggTrade(msg: unknown, venue: 'binance-fut' | 'binance-spot'): Trade | null {
  const r = aggTrade.safeParse(msg);
  if (!r.success) return null;
  const m = r.data;
  return { venue, id: String(m.a), tsMs: m.T, price: m.p, size: m.q, side: m.m ? 'sell' : 'buy' };
}

const depth = z.object({
  e: z.literal('depthUpdate'),
  E: z.number().int(),
  b: z.array(level),
  a: z.array(level),
});

/** USDⓈ-M partial book depth (`<symbol>@depth20@100ms`). */
export function parseBinanceDepth(msg: unknown): BookSnapshot | null {
  const r = depth.safeParse(msg);
  if (!r.success) return null;
  return { bids: r.data.b, asks: r.data.a, tsMs: r.data.E };
}

const combined = z.object({ stream: z.string(), data: z.unknown() });

/** Unwraps a combined-stream frame `{stream, data}` (`/stream?streams=...`). */
export function unwrapCombined(msg: unknown): { stream: string; data: unknown } | null {
  const r = combined.safeParse(msg);
  return r.success ? r.data : null;
}
