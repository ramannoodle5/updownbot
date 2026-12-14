import { afterEach, describe, expect, it, vi } from 'vitest';
import { evaluate, gradeOf } from '../src/evaluate';
import { INDICATORS } from '../src/indicators/registry';
import { FEATURE_NAMES, V0_MODEL } from '../src/model';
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
    [0.7, 0.7, 'A+'],
    [0.5199, 0.9, 'D'],
    [0.52, 0.9, 'C'],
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

describe('reason ranking', () => {
  afterEach(() => vi.restoreAllMocks());
  const allVotes = (v: number): void => {
    for (const i of INDICATORS) vi.spyOn(i, 'vote').mockReturnValue(v);
  };

  it('ranks the indicator with a large trained weight first', () => {
    allVotes(0.8);
    const target = INDICATORS.find((i) => i.group === 'vol')!;
    const spec = V0_MODEL('15m');
    spec.weights[FEATURE_NAMES.indexOf(target.id)] = 5;
    const ev = evaluate(scenario(1, 11), spec);
    expect(ev.direction).toBe('UP');
    expect(ev.reasons[0]).toBe(target.reasonUp);
  });

  it('under V0 with equal votes ranks by groupWeight / groupSize (vol 0.2/3 beats flow 0.4/12)', () => {
    allVotes(0.8);
    const ev = evaluate(scenario(1, 11), V0_MODEL('15m'));
    const vol = INDICATORS.filter((i) => i.group === 'vol').map((i) => i.reasonUp);
    expect(ev.reasons).toHaveLength(3);
    expect([...ev.reasons].sort()).toEqual([...vol].sort());
  });

  it('under V0 a flow indicator outranks trend/momentum when vol is silent', () => {
    allVotes(0.8);
    for (const i of INDICATORS.filter((x) => x.group === 'vol')) vi.spyOn(i, 'vote').mockReturnValue(0);
    const ev = evaluate(scenario(1, 11), V0_MODEL('15m'));
    const flow = INDICATORS.filter((i) => i.group === 'flow').map((i) => i.reasonUp);
    expect(ev.reasons.every((r) => flow.includes(r))).toBe(true);
  });
});
