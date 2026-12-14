import { config, worthIt, type MarketWindow } from '@dexup/core';
import { describe, expect, it } from 'vitest';
import { callWindowRule, whyNoCall, type ScanRead } from '../src/lib/scanReason';

const B = config.grades.B;
const scan = (o: Partial<ScanRead> = {}): ScanRead => ({
  kind: '5m', direction: 'UP', grade: 'C', agree: 12, total: 31, askUp: 0.5, askDown: 0.5, ...o,
});
const W: MarketWindow = { kind: '5m', start: 1_000_200, end: 1_000_500, slug: 'btc-updown-5m-1000200' };
const mid = W.start + 120; // inside the callable part of the window

describe('whyNoCall', () => {
  it('no scan yet: waiting', () => {
    expect(whyNoCall(null, { nowSec: mid, window: W }).reason).toBe('Waiting for live data…');
  });

  it('warming up (flag absent is fine)', () => {
    expect(whyNoCall(scan({ warming: true }), { nowSec: mid, window: W }).reason).toBe('Warming up: collecting data');
    expect(whyNoCall(scan(), { nowSec: mid, window: W }).reason).not.toMatch(/Warming/);
  });

  it('a weak read (C or D) names the B thresholds from config', () => {
    const need = Math.ceil(B.minAgree * 31 - 1e-9);
    const text = `Not strong enough yet: needs ${Math.round(B.minP * 100)}% and ${need}/31 indicators for a B`;
    expect(whyNoCall(scan({ grade: 'C' }), { nowSec: mid, window: W }).reason).toBe(text);
    expect(whyNoCall(scan({ grade: 'D', p: 0.51 }), { nowSec: mid, window: W }).reason).toBe(text);
    expect(text).toBe('Not strong enough yet: needs 58% and 18/31 indicators for a B'); // 0.55 × 31 = 17.05 → 18
  });

  it('a good read whose ask is above what it is worth (core worthIt + taker fee)', () => {
    const p = 0.62;
    const maxCents = Math.floor(worthIt(p, 0.62).maxPrice * 100 + 1e-9);
    const r = whyNoCall(scan({ grade: 'B', p, direction: 'DOWN', askDown: 0.62, askUp: 0.4 }), { nowSec: mid, window: W });
    expect(r.reason).toBe(`Good read, but Polymarket's price (62¢) is above what it's worth (${maxCents}¢)`);
    expect(maxCents).toBe(56); // 0.62 − 4¢ edge − 1.2¢ taker fee
  });

  it('a good read at a good price, an unreadable price, or no win chance in the scan', () => {
    expect(whyNoCall(scan({ grade: 'A', p: 0.66, askUp: 0.5 }), { nowSec: mid, window: W }).reason).toMatch(/good price/);
    expect(whyNoCall(scan({ grade: 'A', p: 0.66, askUp: null }), { nowSec: mid, window: W }).reason)
      .toBe("Good read, but Polymarket's price can't be read right now");
    expect(whyNoCall(scan({ grade: 'A' }), { nowSec: mid, window: W }).reason)
      .toBe("Good read: checking whether Polymarket's price is worth paying");
  });

  it('outside the callable part of the window', () => {
    expect(whyNoCall(scan({ grade: 'A+' }), { nowSec: W.start + 2, window: W }).reason).toBe('Window just opened: calls can start at 0:05');
    expect(whyNoCall(scan({ grade: 'A+' }), { nowSec: W.end - 30, window: W }).reason)
      .toBe('Too late for this window: calls stop 1:00 before close. The next window starts soon.');
  });

  it('carries the read for the panel (admin view): lean, win chance, grade, agreement', () => {
    expect(whyNoCall(scan({ direction: 'DOWN', p: 0.554, grade: 'C', agree: 14 }), { nowSec: mid, window: W }, { admin: true })).toMatchObject({
      lean: 'DOWN', winChance: 55, grade: 'C', agree: 14, total: 31,
    });
    expect(whyNoCall(scan(), { nowSec: mid, window: W }).winChance).toBeNull();
  });
});

describe('callWindowRule', () => {
  it('reads earliestSec and cutoffSec from config', () => {
    expect(config.earliestSec).toBe(5);
    expect(callWindowRule('5m')).toBe('Calls can come from 0:05 until 1:00 before close');
    expect(callWindowRule('15m')).toBe('Calls can come from 0:05 until 3:00 before close');
  });
});

describe('whyNoCall: what Pro sees vs admin (C/D are internal only)', () => {
  const at = { nowSec: mid, window: W };
  it('Pro: a C/D read shows "below B" and no win chance; lean, agreement and the reason stay', () => {
    for (const grade of ['C', 'D'] as const) {
      const r = whyNoCall(scan({ grade, p: 0.554, direction: 'DOWN', agree: 14 }), at, { admin: false });
      expect(r).toMatchObject({ lean: 'DOWN', grade: 'below B', winChance: null, agree: 14, total: 31 });
      expect(r.reason).toBe('Not strong enough yet: needs 58% and 18/31 indicators for a B');
    }
  });

  it('Pro is the default viewer', () => {
    expect(whyNoCall(scan({ grade: 'C', p: 0.55 }), at)).toMatchObject({ grade: 'below B', winChance: null });
  });

  it('Pro: no win chance at all while warming, even for a B+ read', () => {
    const r = whyNoCall(scan({ grade: 'A', p: 0.66, warming: true }), at, { admin: false });
    expect(r.winChance).toBeNull();
    expect(r.grade).toBe('A');
  });

  it('Pro: a B+ read keeps its grade and win chance; the price line names cents, never p', () => {
    const r = whyNoCall(scan({ grade: 'B', p: 0.62, direction: 'DOWN', askDown: 0.62, askUp: 0.4 }), at, { admin: false });
    expect(r).toMatchObject({ grade: 'B', winChance: 62 });
    expect(r.reason).toBe("Good read, but Polymarket's price (62¢) is above what it's worth (56¢)");
    expect(r.reason).not.toMatch(/%/);
  });

  it('admin sees everything: the C/D letter, p, p while warming, and p on the price line', () => {
    expect(whyNoCall(scan({ grade: 'D', p: 0.51 }), at, { admin: true })).toMatchObject({ grade: 'D', winChance: 51 });
    expect(whyNoCall(scan({ grade: 'C', p: 0.55, warming: true }), at, { admin: true })).toMatchObject({ grade: 'C', winChance: 55 });
    const r = whyNoCall(scan({ grade: 'B', p: 0.62, direction: 'DOWN', askDown: 0.62, askUp: 0.4 }), at, { admin: true });
    expect(r.reason).toBe("Good read, but Polymarket's price (62¢) is above what it's worth (56¢ at a 62% win chance)");
  });
});
