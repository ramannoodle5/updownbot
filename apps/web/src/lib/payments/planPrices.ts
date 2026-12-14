import 'server-only';
import { cacheLife } from 'next/cache';
import Stripe from 'stripe';
import { toPriceInfo, type PlanPrices } from './prices';

/**
 * Pro prices, read from Stripe (never hard-coded). Cached so they are fetched at build time
 * and refreshed daily. Without Stripe env vars both are null and the page says
 * "price shown at checkout".
 */
export async function getPlanPrices(): Promise<PlanPrices> {
  'use cache';
  cacheLife('days');
  const key = process.env.STRIPE_SECRET_KEY;
  const ids = { pro_monthly: process.env.STRIPE_PRICE_PRO_MONTHLY, pro_yearly: process.env.STRIPE_PRICE_PRO_YEARLY };
  const out: PlanPrices = { pro_monthly: null, pro_yearly: null };
  if (!key) return out;
  const stripe = new Stripe(key);
  for (const k of ['pro_monthly', 'pro_yearly'] as const) {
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
