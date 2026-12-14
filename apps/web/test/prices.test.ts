import { describe, expect, it } from 'vitest';
import { formatPrice, toPriceInfo, yearlySavingPct } from '../src/lib/payments/prices';

describe('prices from Stripe', () => {
  it('toPriceInfo reads amount, currency and interval', () => {
    expect(toPriceInfo({ unit_amount: 2900, currency: 'usd', recurring: { interval: 'month', interval_count: 1 } }))
      .toEqual({ amount: 2900, currency: 'usd', interval: 'month' });
    expect(toPriceInfo({ unit_amount: null, currency: 'usd', recurring: null })).toBeNull();
  });

  it('formatPrice shows whole units when exact', () => {
    expect(formatPrice({ amount: 2900, currency: 'usd', interval: 'month' })).toBe('$29');
    expect(formatPrice({ amount: 2950, currency: 'usd', interval: 'month' })).toBe('$29.50');
    expect(formatPrice({ amount: 24000, currency: 'eur', interval: 'year' })).toBe('€240');
  });

  it('yearlySavingPct compares a year of monthly payments with the yearly price', () => {
    const m = { amount: 2900, currency: 'usd', interval: 'month' as const };
    const y = { amount: 24000, currency: 'usd', interval: 'year' as const };
    expect(yearlySavingPct(m, y)).toBe(31);
    expect(yearlySavingPct(m, null)).toBeNull();
    expect(yearlySavingPct(m, { ...y, currency: 'eur' })).toBeNull();
  });
});
