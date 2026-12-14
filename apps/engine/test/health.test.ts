import { describe, expect, it } from 'vitest';
import { engineHealthy, Health, MAX_TICK_AGE_MS, parsePrimaryVenues } from '../src/feeds/health.ts';

const primaries = parsePrimaryVenues({});

describe('Health', () => {
  it('stale then recovered', () => {
    const h = new Health(primaries);
    h.mark('binance-fut', 0);
    h.mark('coinbase', 0);
    expect(h.healthy(2999)).toBe(true);
    expect(h.healthy(3001)).toBe(false);
    h.mark('binance-fut', 3500);
    h.mark('coinbase', 3500);
    expect(h.healthy(3600)).toBe(true);
  });

  it('health requires both primaries', () => {
    const h = new Health(primaries);
    h.mark('binance-fut', 1000);
    expect(h.healthy(1100)).toBe(false);
    h.mark('coinbase', 0);
    h.mark('bybit', 1000);
    expect(h.healthy(3500)).toBe(false);
  });

  it('non-primary venues do not affect health', () => {
    const h = new Health(primaries);
    h.mark('binance-fut', 1000);
    h.mark('coinbase', 1000);
    expect(h.healthy(2000)).toBe(true);
  });

  it('an older mark never moves the clock back', () => {
    const h = new Health(['coinbase']);
    h.mark('coinbase', 5000);
    h.mark('coinbase', 1000);
    expect(h.healthy(7000)).toBe(true);
  });

  it('snapshot gives ms since last seen, Infinity when never seen', () => {
    const h = new Health(primaries);
    h.mark('coinbase', 1000);
    expect(h.snapshot(1250)).toEqual({ 'binance-fut': Infinity, 'binance-spot': Infinity, coinbase: 250, bybit: Infinity });
  });
});

describe('parsePrimaryVenues', () => {
  it('defaults to binance-fut and coinbase', () => {
    expect(parsePrimaryVenues({})).toEqual(['binance-fut', 'coinbase']);
    expect(parsePrimaryVenues({ PRIMARY_VENUES: '' })).toEqual(['binance-fut', 'coinbase']);
  });

  it('parses a trimmed, deduped comma list', () => {
    expect(parsePrimaryVenues({ PRIMARY_VENUES: ' coinbase , bybit,coinbase' })).toEqual(['coinbase', 'bybit']);
  });

  it('lastSeen lists every known venue, null when never seen', () => {
    const h = new Health(['coinbase']);
    h.mark('bybit', 1234);
    expect(h.lastSeen()).toEqual({ 'binance-fut': null, 'binance-spot': null, coinbase: null, bybit: 1234 });
  });

  it('rejects unknown venue names', () => {
    expect(() => parsePrimaryVenues({ PRIMARY_VENUES: 'binance-fut,kraken' })).toThrow(/kraken/);
  });
});

describe('engineHealthy (/healthz)', () => {
  it('needs healthy feeds and a tick that finished within MAX_TICK_AGE_MS', () => {
    expect(MAX_TICK_AGE_MS).toBe(5000);
    expect(engineHealthy({ feedsHealthy: true, lastTickMs: 10_000, nowMs: 15_000 })).toBe(true);
    expect(engineHealthy({ feedsHealthy: true, lastTickMs: 10_000, nowMs: 15_001 })).toBe(false);
    expect(engineHealthy({ feedsHealthy: false, lastTickMs: 10_000, nowMs: 10_500 })).toBe(false);
    expect(engineHealthy({ feedsHealthy: true, lastTickMs: null, nowMs: 10_000 })).toBe(false);
  });
});
