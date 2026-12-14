import { describe, expect, it } from 'vitest';
import { MIN_BARS, SmokeTally } from '../smokeTally.ts';

const bar = { t: 'bar', kind: '1s', bar: { time: 1, open: 1, high: 1, low: 1, close: 1, volume: 0 } };
const win = (kind: '5m' | '15m') => ({ t: 'window', window: { kind, start: 0, end: 300, slug: 's' }, priceToBeat: 1, priceToBeatEst: false });
const snapshot = (kinds: ('5m' | '15m')[]) => ({
  t: 'snapshot', windows: kinds.map((k) => ({ window: { kind: k, start: 0, end: 300, slug: 's' } })), calls: [], bars1s: [], bars1m: [], results: [],
});

describe('SmokeTally', () => {
  it('starts with every check missing', () => {
    const t = new SmokeTally();
    expect(t.missing()).toEqual([
      'snapshot', `bar x${MIN_BARS} (0 so far)`, 'window 5m', 'window 15m', 'scan', 'health:true',
    ]);
    expect(t.done()).toBe(false);
  });

  it('passes once snapshot, enough bars, both windows, a scan and health:true arrived', () => {
    const t = new SmokeTally();
    t.record(snapshot(['5m']));
    for (let i = 0; i < MIN_BARS; i++) t.record(bar);
    t.record(win('15m'));
    t.record({ t: 'scan', kind: '5m' });
    t.record({ t: 'health', healthy: true });
    expect(t.missing()).toEqual([]);
    expect(t.done()).toBe(true);
  });

  it('counts bars and does not accept health:false', () => {
    const t = new SmokeTally();
    for (let i = 0; i < MIN_BARS - 1; i++) t.record(bar);
    t.record({ t: 'health', healthy: false });
    expect(t.missing()).toContain(`bar x${MIN_BARS} (${MIN_BARS - 1} so far)`);
    expect(t.missing()).toContain('health:true');
  });

  it('health can come from the /healthz probe instead of a health message', () => {
    const t = new SmokeTally();
    t.healthProbe(true);
    expect(t.missing()).not.toContain('health:true');
  });

  it('a snapshot that says healthy counts as health:true', () => {
    const t = new SmokeTally();
    t.record({ ...snapshot([]), healthy: true });
    expect(t.missing()).not.toContain('health:true');
    t.record({ ...snapshot([]), healthy: false });
    expect(t.missing()).toContain('health:true');
  });

  it('a later health:false undoes an earlier health:true', () => {
    const t = new SmokeTally();
    t.record({ t: 'health', healthy: true });
    t.record({ t: 'health', healthy: false });
    expect(t.missing()).toContain('health:true');
  });

  it('ignores junk and unknown messages', () => {
    const t = new SmokeTally();
    t.record(null);
    t.record('x');
    t.record({ t: 'plan', plan: 'pro' });
    t.record({ t: 'window' });
    expect(t.missing()).toHaveLength(6);
  });
});
