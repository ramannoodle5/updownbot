import { config, gradeRules, takerFee, worthIt, type MarketWindow } from '@dexup/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { callWindowRule, leanHeadline, NO_CALL_HEADLINE, warmupLine, whyNoCall, type ScanRead } from '../src/lib/scanReason';

const scan = (o: Partial<ScanRead> = {}): ScanRead => ({
  kind: '5m', direction: 'UP', grade: 'C', agree: 12, total: 31, askUp: 0.5, askDown: 0.5, ...o,
});
const W: MarketWindow = { kind: '5m', start: 1_000_200, end: 1_000_500, slug: 'btc-updown-5m-1000200' };
const W15: MarketWindow = { kind: '15m', start: 1_000_800, end: 1_001_700, slug: 'btc-updown-15m-1000800' };
const mid = W.start + 120; // inside the callable part of the window
const at = { nowSec: mid, window: W };

// Every test starts from the shared tables; per-market overrides are set where a test needs them.
const saved = { grades: config.gradesByKind, edge: config.minEdgeByKind };
beforeEach(() => {
  config.gradesByKind = {};
  config.minEdgeByKind = {};
});
afterEach(() => {
  config.gradesByKind = saved.grades;
  config.minEdgeByKind = saved.edge;
});

describe('whyNoCall: the headline is the lean, never a call', () => {
  it('"Leaning UP/DOWN" from the live read; the plain no-call words without a read or while warming', () => {
    expect(whyNoCall(scan(), at)).toMatchObject({ headline: 'Leaning UP', lean: 'UP' });
    expect(whyNoCall(scan({ grade: 'A+', p: 0.8, direction: 'DOWN', agree: 30 }), at)).toMatchObject({ headline: 'Leaning DOWN', lean: 'DOWN' });
    expect(whyNoCall(scan({ direction: 'DOWN' }), { nowSec: W.end - 30, window: W })).toMatchObject({ headline: 'Leaning DOWN' }); // too late still leans
    for (const s of [null, scan({ warming: true })]) {
      expect(whyNoCall(s, at)).toMatchObject({ headline: 'No call yet for this window', lean: null });
    }
    expect(NO_CALL_HEADLINE).toBe('No call yet for this window');
    expect(leanHeadline('UP')).toBe('Leaning UP');
  });

  it('Pro gets the lean but no grade or win chance (no adminRead), only agreement and the reason', () => {
    const r = whyNoCall(scan({ grade: 'A+', p: 0.97, direction: 'DOWN', agree: 30, askDown: 0.5 }), at);
    expect(r.adminRead).toBeNull();
    expect(r).toMatchObject({ agree: 30, total: 31, lean: 'DOWN' });
    expect(JSON.stringify(r)).not.toMatch(/97|A\+/);
  });

  it('admin gets the live read: lean, p, grade letter, n/31 (C/D included, also while warming)', () => {
    expect(whyNoCall(scan({ direction: 'DOWN', p: 0.554, grade: 'C', agree: 14 }), at, { admin: true }).adminRead).toEqual({
      lean: 'DOWN', winChance: 55, grade: 'C', agree: 14, total: 31,
    });
    expect(whyNoCall(scan({ grade: 'D', p: 0.51, warming: true }), at, { admin: true }).adminRead).toMatchObject({ grade: 'D', winChance: 51 });
    expect(whyNoCall(scan({ grade: 'B' }), at, { admin: true }).adminRead?.winChance).toBeNull();
    expect(whyNoCall(null, at, { admin: true }).adminRead).toBeNull();
  });
});

describe('whyNoCall: the reason line', () => {
  it('no scan yet: waiting', () => {
    expect(whyNoCall(null, at).reason).toBe('Waiting for live data…');
  });

  it('warming up: the countdown, or "collecting data" without progress', () => {
    expect(whyNoCall(scan({ warming: true }), at).reason).toBe('Warming up: collecting data');
    expect(whyNoCall(scan({ warming: true, warmup: { bars1s: 900, need1s: 900, bars1m: 23, need1m: 60 } }), at).reason)
      .toBe('Warming up: 23 of 60 minutes collected (about 37 min left)');
    expect(whyNoCall(scan(), at).reason).not.toMatch(/Warming/);
  });

  it('a weak read (C or D, or the C Pro gets for both) names the B cutoffs of its own market', () => {
    const B = gradeRules('5m').B;
    const need = Math.ceil(B.minAgree * 31 - 1e-9);
    const text = `Not strong enough yet: needs ${Math.round(B.minP * 100)}% and ${need}/31 for a B`;
    expect(whyNoCall(scan({ grade: 'C' }), at).reason).toBe(text);
    expect(whyNoCall(scan({ grade: 'D', p: 0.51 }), at).reason).toBe(text);
    expect(text).toBe('Not strong enough yet: needs 58% and 18/31 for a B'); // 0.55 × 31 = 17.05 → 18
  });

  it('per-market cutoffs: a 15m scan reads the 15m grade table', () => {
    config.gradesByKind = { '15m': { 'A+': { minP: 0.75, minAgree: 0.75 }, A: { minP: 0.68, minAgree: 0.66 }, B: { minP: 0.6, minAgree: 0.6 } } };
    expect(whyNoCall(scan({ kind: '15m' }), { nowSec: W15.start + 120, window: W15 }).reason)
      .toBe('Not strong enough yet: needs 60% and 19/31 for a B');
    expect(whyNoCall(scan({ kind: '5m' }), at).reason).toBe('Not strong enough yet: needs 58% and 18/31 for a B');
  });

  it('price too high: names the price and what it is worth in cents, never p', () => {
    const p = 0.62;
    const maxCents = Math.floor(worthIt(p, 0.62).maxPrice * 100 + 1e-9);
    const r = whyNoCall(scan({ grade: 'B', p, direction: 'DOWN', askDown: 0.62, askUp: 0.4 }), at);
    expect(r.reason).toBe(`Price too high: Polymarket is at 62¢, worth it only up to ${maxCents}¢`);
    expect(maxCents).toBe(56); // 0.62 − 4¢ edge − 1.2¢ taker fee
    expect(r.reason).not.toMatch(/%/);
  });

  it('per-market edge: the worth-it limit uses the scan market minEdge', () => {
    config.minEdgeByKind = { '15m': 0.08 };
    const s = scan({ kind: '15m', grade: 'B', p: 0.62, direction: 'UP', askUp: 0.55 });
    const r = whyNoCall(s, { nowSec: W15.start + 120, window: W15 });
    const max = Math.floor(worthIt(0.62, 0.55, takerFee, '15m').maxPrice * 100 + 1e-9);
    expect(r.reason).toBe(`Price too high: Polymarket is at 55¢, worth it only up to ${max}¢`);
    expect(whyNoCall({ ...s, kind: '5m' }, at).reason).toMatch(/fair price/); // 5m keeps the shared 4¢
  });

  it('a strong read at a fair price, an unreadable price, or no p (Pro wire: no p for C/D)', () => {
    expect(whyNoCall(scan({ grade: 'A', p: 0.66, askUp: 0.5 }), at).reason).toBe('Strong read at a fair price: a call can post any second');
    expect(whyNoCall(scan({ grade: 'A', p: 0.66, askUp: null }), at).reason).toBe("Polymarket's price can't be read right now");
    expect(whyNoCall(scan({ grade: 'A' }), at).reason).toBe("Checking whether Polymarket's price is worth paying");
  });

  it('outside the callable part of the window', () => {
    expect(whyNoCall(scan({ grade: 'A+' }), { nowSec: W.start + 2, window: W }).reason).toBe('Window just opened: calls can start at 0:05');
    expect(whyNoCall(scan({ grade: 'A+' }), { nowSec: W.end - 30, window: W }).reason).toBe('Too late for this window: calls stop 1:00 before close');
  });
});

describe('warmupLine', () => {
  it('uses whichever of the 1s and 1m counts is the bottleneck (one 1s bar = 1 s)', () => {
    // 1m: 37 min left; 1s: 600 s left → 1m is the bottleneck.
    expect(warmupLine({ bars1s: 300, need1s: 900, bars1m: 23, need1m: 60 })).toBe('Warming up: 23 of 60 minutes collected (about 37 min left)');
    // 1s: 840 s left; 1m: 2 min left → 1s is the bottleneck, shown in minutes.
    expect(warmupLine({ bars1s: 60, need1s: 900, bars1m: 58, need1m: 60 })).toBe('Warming up: 1 of 15 minutes collected (about 14 min left)');
    expect(warmupLine({ bars1s: 870, need1s: 900, bars1m: 60, need1m: 60 })).toBe('Warming up: 14 of 15 minutes collected (under a minute left)');
    expect(warmupLine({ bars1s: 900, need1s: 900, bars1m: 60, need1m: 60 })).toBe('Warming up: almost ready');
  });

  it('absent or malformed progress: collecting data', () => {
    expect(warmupLine(undefined)).toBe('Warming up: collecting data');
    expect(warmupLine({ bars1s: Number.NaN, need1s: 900, bars1m: 1, need1m: 60 })).toBe('Warming up: collecting data');
  });
});

describe('callWindowRule', () => {
  it('reads earliestSec and cutoffSec from config', () => {
    expect(config.earliestSec).toBe(5);
    expect(callWindowRule('5m')).toBe('Calls can come from 0:05 until 1:00 before close');
    expect(callWindowRule('15m')).toBe('Calls can come from 0:05 until 3:00 before close');
  });
});
