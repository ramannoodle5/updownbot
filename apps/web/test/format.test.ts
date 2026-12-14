import { describe, expect, it } from 'vitest';
import { cents, marketLabel, pct, signedPct, usd, utc } from '../src/lib/format';
import { safeNext } from '../src/lib/env';

describe('format', () => {
  it('cents rounds a share price to whole cents', () => {
    expect(cents(0.55)).toBe('55¢');
    expect(cents(0.5549)).toBe('55¢');
    expect(cents(null)).toBe('—');
  });

  it('pct, usd and signedPct', () => {
    expect(pct(0.724)).toBe('72%');
    expect(pct(0.724, 1)).toBe('72.4%');
    expect(usd(81.8)).toBe('+$81.80');
    expect(usd(-100)).toBe('−$100.00');
    expect(usd(0)).toBe('$0.00');
    expect(signedPct(12.34)).toBe('+12.3%');
    expect(signedPct(-3)).toBe('−3.0%');
  });

  it('utc is stable and timezone-free', () => {
    expect(utc(new Date('2027-01-15T14:05:59Z'))).toBe('2027-01-15 14:05 UTC');
  });

  it('marketLabel', () => {
    expect(marketLabel('5m')).toBe('BTC 5m');
    expect(marketLabel('15m')).toBe('BTC 15m');
  });
});

describe('safeNext', () => {
  it('allows only same-site paths', () => {
    expect(safeNext('/account')).toBe('/account');
    expect(safeNext('//evil.test')).toBe('/app');
    expect(safeNext('/\\evil.test')).toBe('/app');
    expect(safeNext('https://evil.test')).toBe('/app');
    expect(safeNext(null)).toBe('/app');
  });
});
