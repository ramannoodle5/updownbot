import 'server-only';
import { cacheLife } from 'next/cache';
import Stripe from 'stripe';
import { toPriceInfo, type PlanPrices } from './prices';
import { PRICE_KEYS } from './provider';

/** Whether the founding offer is switched on (its Stripe price id is set). */
export function foundingOffered(): boolean {
  return !!process.env.STRIPE_PRICE_FOUNDING;
}

/**
 * Pro prices, read from Stripe (never hard-coded). Cached so they are fetched at build time
 * and refreshed daily. Without Stripe env vars they are null and the page says
 * "price shown at checkout". `founding` is offered only when STRIPE_PRICE_FOUNDING is set.
 */
export async function getPlanPrices(): Promise<PlanPrices> {
  'use cache';
  cacheLife('days');
  const key = process.env.STRIPE_SECRET_KEY;
  const ids = {
    pro_monthly: process.env.STRIPE_PRICE_PRO_MONTHLY,
    pro_yearly: process.env.STRIPE_PRICE_PRO_YEARLY,
    founding: process.env.STRIPE_PRICE_FOUNDING,
  };
  const out: PlanPrices = { pro_monthly: null, pro_yearly: null, founding: null };
  if (!key) return out;
  const stripe = new Stripe(key);
  for (const k of PRICE_KEYS) {
    const id = ids[k];
    if (!id) continue;
    try {
      out[k] = toPriceInfo(await stripe.prices.retrieve(id));
    } catch (e) {
      console.error(`could not read Stripe price ${k}`, (e as Error).message);
    }
  }
  return out;
}
