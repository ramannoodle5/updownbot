import { describe, expect, it } from 'vitest';
import { evaluate, gradeOf } from '../src/evaluate';
import { INDICATORS } from '../src/indicators/registry';
import { V0_MODEL } from '../src/model';
import { scenario } from './fixtures';

describe('gradeOf', () => {
  it.each([
    [0.72, 0.75, 'A+'],
    [0.72, 0.63, 'A'],
    [0.72, 0.6, 'B'],
    [0.66, 0.63, 'A'],
    [0.6, 0.56, 'B'],
    [0.6, 0.5, 'C'],
    [0.51, 0.9, 'D'],
  ])('gradeOf(%f, %f) = %s', (p, a, g) => {
    expect(gradeOf(p, a)).toBe(g);
  });
});

describe('evaluate', () => {
  it('uptrend fixture calls UP with reasons from agreeing indicators', () => {
    const ev = evaluate(scenario(1, 11), V0_MODEL('15m'));
    expect(ev.direction).toBe('UP');
    expect(ev.p).toBeCloseTo(Math.max(ev.pUp, 1 - ev.pUp), 12);
    expect(ev.total).toBe(31);
    expect(ev.reasons.length).toBeGreaterThan(0);
    expect(ev.reasons.length).toBeLessThanOrEqual(3);
    const agreeing = new Set(
      INDICATORS.filter((i) => ev.votes[i.id]! >= 0.1).map((i) => i.reasonUp),
    );
    for (const r of ev.reasons) expect(agreeing.has(r)).toBe(true);
    const n = INDICATORS.filter((i) => ev.votes[i.id]! >= 0.1).length;
    expect(ev.agree).toBe(n);
  });
  it('downtrend fixture calls DOWN with reasonDown strings', () => {
    const ev = evaluate(scenario(-1, 11), V0_MODEL('15m'));
    expect(ev.direction).toBe('DOWN');
    const agreeing = new Set(
      INDICATORS.filter((i) => ev.votes[i.id]! <= -0.1).map((i) => i.reasonDown),
    );
    for (const r of ev.reasons) expect(agreeing.has(r)).toBe(true);
  });
});
