import type { DerivSnapshot } from '@dexup/core';
import { z } from 'zod';

/** One forced order. side BUY = a short was liquidated (forced buy); SELL = a long was liquidated. */
export interface Liquidation {
  side: 'buy' | 'sell';
  usd: number;
  tsMs: number;
}

const num = z.string().transform(Number).pipe(z.number());
const nonneg = num.pipe(z.number().nonnegative());

const forceOrder = z.object({
  e: z.literal('forceOrder'),
  o: z.object({
    S: z.enum(['BUY', 'SELL']),
    p: nonneg,
    ap: nonneg,
    z: nonneg,
    T: z.number().int(),
  }),
});

/** Binance `<symbol>@forceOrder`. USD = filled accumulated qty x average price (order price if ap is 0). */
export function parseForceOrder(msg: unknown): Liquidation | null {
  const r = forceOrder.safeParse(msg);
  if (!r.success) return null;
  const o = r.data.o;
  const px = o.ap > 0 ? o.ap : o.p;
  return { side: o.S === 'BUY' ? 'buy' : 'sell', usd: o.z * px, tsMs: o.T };
}

const openInterest = z.object({ openInterest: nonneg });
const premiumIndex = z.object({ lastFundingRate: z.string().min(1).pipe(num) });

/** GET /fapi/v1/openInterest → open interest in BTC, or null on shape mismatch. */
export function parseOpenInterest(json: unknown): number | null {
  const r = openInterest.safeParse(json);
  return r.success ? r.data.openInterest : null;
}

/** GET /fapi/v1/premiumIndex → lastFundingRate, or null on shape mismatch. */
export function parseFunding(json: unknown): number | null {
  const r = premiumIndex.safeParse(json);
  return r.success ? r.data.lastFundingRate : null;
}

const LIQ_WINDOW_MS = 60_000;
const OI_KEEP = 60;

/** Derivatives state kept by the hub: last 60 OI polls, latest funding, 60 s rolling liquidation sums. */
export class DerivState {
  private oi: number[] = [];
  private funding = 0;
  private liqs: Liquidation[] = [];

  addOi(v: number): void {
    this.oi.push(v);
    if (this.oi.length > OI_KEEP) this.oi.splice(0, this.oi.length - OI_KEEP);
  }

  setFunding(f: number): void {
    this.funding = f;
  }

  addLiq(l: Liquidation): void {
    this.liqs.push(l);
  }

  snapshot(nowMs: number): DerivSnapshot {
    this.liqs = this.liqs.filter((l) => nowMs - l.tsMs <= LIQ_WINDOW_MS);
    let buy = 0;
    let sell = 0;
    for (const l of this.liqs) {
      if (l.side === 'buy') buy += l.usd;
      else sell += l.usd;
    }
    return { oi: [...this.oi], funding: this.funding, liqBuyUsd60s: buy, liqSellUsd60s: sell };
  }
}
