import { describe, it, expect } from 'vitest';
import { openScalp, stepScalp, scalpPnl } from '../src/scalp';
import config from '../src/config';

const rule = config.scalpRules[0]!; // 5m-a tp .15 sl .12 hold 90
const END = 300;

describe('scalp', () => {
  it('default rules', () => {
    expect(config.scalpRules.map((r) => r.id)).toEqual(['5m-a', '5m-b', '15m-a', '15m-b']);
  });
  it('tp exit', () => {
    let p = openScalp(rule, 'c1', 0.5, 10);
    p = stepScalp(p, 0.55, 20, END, null);
    expect(p.exit).toBeNull();
    p = stepScalp(p, 0.66, 30, END, null);
    expect(p.exit).toBe(0.66);
    expect(p.reason).toBe('tp');
    expect(p.exitSec).toBe(30);
  });
  it('sl exit', () => {
    let p = openScalp(rule, 'c1', 0.5, 10);
    p = stepScalp(p, 0.45, 20, END, null);
    p = stepScalp(p, 0.37, 30, END, null);
    expect(p.reason).toBe('sl');
    expect(p.exit).toBe(0.37);
  });
  it('tolerance at exact tp', () => {
    const p = stepScalp(openScalp(rule, 'c', 0.5, 0), 0.5 + 0.15, 5, END, null);
    expect(p.reason).toBe('tp');
  });
  it('time exit', () => {
    let p = openScalp(rule, 'c1', 0.5, 10);
    p = stepScalp(p, 0.52, 99, END, null);
    expect(p.exit).toBeNull();
    p = stepScalp(p, 0.52, 100, END, null);
    expect(p.reason).toBe('time');
    expect(p.exit).toBe(0.52);
  });
  it('time with null bid stays open', () => {
    const p = stepScalp(openScalp(rule, 'c', 0.5, 0), null, 200, END, null);
    expect(p.exit).toBeNull();
  });
  it('settle', () => {
    let p = openScalp({ ...rule, maxHoldSec: 9999 }, 'c1', 0.5, 10);
    p = stepScalp(p, 0.55, 200, END, null);
    p = stepScalp(p, 0.55, END, END, true);
    expect(p.exit).toBe(1);
    expect(p.reason).toBe('settle');
    const l = stepScalp(openScalp({ ...rule, maxHoldSec: 9999 }, 'c', 0.5, 10), 0.5, END, END, false);
    expect(l.exit).toBe(0);
  });
  it('settle waits when unresolved', () => {
    const p = stepScalp(openScalp({ ...rule, maxHoldSec: 9999 }, 'c', 0.5, 10), 0.5, END + 5, END, null);
    expect(p.exit).toBeNull();
  });
  it('closed unchanged, input not mutated', () => {
    const open = openScalp(rule, 'c', 0.5, 0);
    const snap = JSON.stringify(open);
    const closed = stepScalp(open, 0.7, 5, END, null);
    expect(JSON.stringify(open)).toBe(snap);
    expect(stepScalp(closed, 0.1, 6, END, null)).toBe(closed);
  });
  it('pnl fee 0', () => {
    const p = stepScalp(openScalp(rule, 'c', 0.5, 0), 0.66, 5, END, null);
    expect(scalpPnl(p, 100, () => 0)).toBeCloseTo(32, 9);
  });
  it('pnl with fees; settle has no exit fee', () => {
    const p = stepScalp(openScalp(rule, 'c', 0.5, 0), 0.66, 5, END, null);
    const f = (x: number) => 0.05 * x * (1 - x);
    expect(scalpPnl(p)).toBeCloseTo(200 * 0.66 - 100 - f(0.5) * 200 - f(0.66) * 200, 9);
    const s = stepScalp(openScalp({ ...rule, maxHoldSec: 9999 }, 'c', 0.5, 0), 0.5, END, END, true);
    expect(scalpPnl(s)).toBeCloseTo(200 - 100 - f(0.5) * 200, 9);
  });
  it('pnl on open throws', () => {
    expect(() => scalpPnl(openScalp(rule, 'c', 0.5, 0))).toThrow();
  });
  it('settle beats tp when window has ended', () => {
    const p = stepScalp(openScalp(rule, 'c', 0.5, 0), 0.9, END, END, false);
    expect(p.reason).toBe('settle');
    expect(p.exit).toBe(0);
  });
  it('tp beats time on the same tick', () => {
    const p = stepScalp(openScalp(rule, 'c', 0.5, 0), 0.7, 90, END, null);
    expect(p.reason).toBe('tp');
  });
  it('pnl throws for entry <= 0', () => {
    const p = { ...openScalp(rule, 'c', 0, 0), exit: 0.5, exitSec: 1, reason: 'time' as const };
    expect(() => scalpPnl(p)).toThrow();
  });
});
