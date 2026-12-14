import type { PriceKey } from './provider';

export interface PriceInfo {
  /** Minor units (cents). */
  amount: number;
  currency: string;
  interval: 'day' | 'week' | 'month' | 'year';
}

type StripePriceLike = {
  unit_amount: number | null;
  currency: string;
  recurring: { interval: string; interval_count?: number } | null;
};

const INTERVALS: readonly string[] = ['day', 'week', 'month', 'year'];

export function toPriceInfo(p: StripePriceLike): PriceInfo | null {
  if (p.unit_amount === null || !p.recurring || !INTERVALS.includes(p.recurring.interval)) return null;
  return { amount: p.unit_amount, currency: p.currency, interval: p.recurring.interval as PriceInfo['interval'] };
}

export function formatPrice(p: PriceInfo): string {
  const whole = p.amount % 100 === 0;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: p.currency.toUpperCase(),
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  }).format(p.amount / 100);
}

/** Percent saved by paying yearly instead of 12 monthly payments (same currency only). */
export function yearlySavingPct(monthly: PriceInfo | null, yearly: PriceInfo | null): number | null {
  if (!monthly || !yearly || monthly.currency !== yearly.currency) return null;
  if (monthly.interval !== 'month' || yearly.interval !== 'year') return null;
  const full = monthly.amount * 12;
  return full > 0 ? Math.round((1 - yearly.amount / full) * 100) : null;
}

export type PlanPrices = Record<PriceKey, PriceInfo | null>;
