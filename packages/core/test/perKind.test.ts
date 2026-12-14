import { afterEach, describe, expect, it } from 'vitest';
import config from '../src/config';
import { gradeOf, gradeRules } from '../src/evaluate';
import { minEdgeFor, worthIt } from '../src/market';

describe('per-market thresholds', () => {
  const tuned = { grades: { ...config.gradesByKind }, edge: { ...config.minEdgeByKind } };
  afterEach(() => {
    config.gradesByKind = { ...tuned.grades };
    config.minEdgeByKind = { ...tuned.edge };
  });
  it('the tuned tables keep every grade ordered: A+ at least as strict as A, A as B', () => {
    for (const kind of ['5m', '15m'] as const) {
      const g = gradeRules(kind);
      expect(g['A+'].minP).toBeGreaterThanOrEqual(g.A.minP);
      expect(g.A.minP).toBeGreaterThanOrEqual(g.B.minP);
      expect(g['A+'].minAgree).toBeGreaterThanOrEqual(g.A.minAgree);
      expect(g.A.minAgree).toBeGreaterThanOrEqual(g.B.minAgree);
      expect(g.B.minP).toBeGreaterThan(config.dCutoffP);
      expect(minEdgeFor(kind)).toBeGreaterThanOrEqual(0);
    }
  });
  it('falls back to the shared tables', () => {
    config.gradesByKind = {};
    config.minEdgeByKind = {};
    expect(gradeRules('15m')).toBe(config.grades);
    expect(minEdgeFor('5m')).toBe(config.minEdge);
    expect(gradeOf(0.59, 0.56, '15m')).toBe('B');
  });
  it('uses a market override for grades and edge', () => {
    config.gradesByKind = {};
    config.minEdgeByKind = {};
    config.gradesByKind['15m'] = { 'A+': { minP: 0.75, minAgree: 0.7 }, A: { minP: 0.68, minAgree: 0.62 }, B: { minP: 0.62, minAgree: 0.55 } };
    config.minEdgeByKind['15m'] = 0.06;
    expect(gradeOf(0.59, 0.56, '15m')).toBe('C');
    expect(gradeOf(0.59, 0.56, '5m')).toBe('B');
    expect(worthIt(0.6, 0.55, () => 0, '15m').pass).toBe(false);
    expect(worthIt(0.6, 0.55, () => 0, '5m').pass).toBe(true);
  });
});
