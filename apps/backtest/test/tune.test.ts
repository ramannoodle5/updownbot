import { FEATURE_NAMES, type ModelSpec, V0_MODEL, config, windowFor } from '@dexup/core';
import { afterEach, describe, expect, it } from 'vitest';
import type { Dataset } from '../src/dataset';
import { edgeSim } from '../src/edgeSim';
import {
  BANDS, type Grid, MIN_CALLS_PER_WEEK, MIN_SHOWN_WIN, SHOWN, type Thresholds, type TuneWindow, agreeCount, agreeFrac, metrics,
  prepareWindows, sharedDefaults, simulate, tune,
} from '../src/tune';
import { gammaItem, stubFetch } from './stubFetch';

/** mulberry32 */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const S0 = 1797112800;

describe('agreement thresholds', () => {
  it('agreeFrac(k) requires exactly k of 31 indicators; the shared cutoffs need 18 / 20 / 22', () => {
    for (let k = 0; k <= 31; k++) expect(agreeCount(agreeFrac(k))).toBe(k);
    expect([config.grades.B, config.grades.A, config.grades['A+']].map((g) => agreeCount(g.minAgree))).toEqual([18, 20, 22]);
  });
});

describe('simulate matches edgeSim (the state machine) for any thresholds', () => {
  const tuned = { grades: { ...config.gradesByKind }, edge: { ...config.minEdgeByKind } };
  afterEach(() => {
    config.gradesByKind = { ...tuned.grades };
    config.minEdgeByKind = { ...tuned.edge };
  });

  // 40 windows; each row's votes and the bias vary, so p and agreement move within a window.
  const N = 40;
  const starts = Array.from({ length: N }, (_, k) => S0 + k * 300);
  const r = rng(7);
  const spec: ModelSpec = { ...V0_MODEL('5m'), version: 't', weights: FEATURE_NAMES.map((_, j) => (j < 31 ? 0.06 : 0)), bias: 0 };
  const ds: Dataset = { X: [], y: new Uint8Array(0), meta: [] };
  for (const s of starts) {
    const lean = r() < 0.5 ? 1 : -1;
    for (let t = s + 5; t <= s + 240; t += 5) {
      const x = new Float64Array(FEATURE_NAMES.length);
      const strength = r();
      for (let j = 0; j < 31; j++) x[j] = r() < 0.4 + 0.5 * strength ? lean * (0.2 + r()) : -lean * r() * 0.3;
      ds.X.push(x);
      ds.meta.push({ slug: windowFor('5m', s).slug, tSec: t });
    }
  }
  ds.y = new Uint8Array(ds.X.length);
  const price = new Map<string, number>();
  const fetchStub = () =>
    stubFetch((u) => {
      if (u.hostname === 'gamma-api.polymarket.com') {
        const slug = u.searchParams.get('slug')!;
        const k = starts.findIndex((s) => windowFor('5m', s).slug === slug);
        return { body: [gammaItem(slug, k % 3 === 0 ? 'DOWN' : k % 7 === 0 ? 'VOID' : 'UP', `${k}a`, `${k}b`)] };
      }
      if (u.hostname === 'data-api.polymarket.com') {
        const token = u.searchParams.get('tokenId')!;
        const start = Number(u.searchParams.get('start'));
        const data = [];
        for (let t = start; t < start + 600; t += 60) {
          const key = `${token}:${t}`;
          if (!price.has(key)) price.set(key, 0.35 + ((t / 60 + token.length * 7 + Number.parseInt(token, 10)) % 9) * 0.04);
          data.push({ timestamp: t, price: price.get(key)!, resolution_seconds: 60 });
        }
        return { body: { data } };
      }
      return undefined;
    });

  const tables: Thresholds[] = [
    sharedDefaults(),
    { grades: { 'A+': { minP: 0.66, minAgree: 0.6 }, A: { minP: 0.6, minAgree: 0.5 }, B: { minP: 0.55, minAgree: 0.4 } }, minEdge: 0.01 },
    { grades: { 'A+': { minP: 0.75, minAgree: 0.75 }, A: { minP: 0.7, minAgree: 0.7 }, B: { minP: 0.62, minAgree: 0.6 } }, minEdge: 0.08 },
  ];

  for (const [i, th] of tables.entries()) {
    it(`table ${i}: same calls, grades, entries and P&L`, async () => {
      const { windows } = await prepareWindows('5m', ds, spec, { fetch: fetchStub() });
      const fast = simulate(windows, th).calls;
      config.gradesByKind = { '5m': th.grades };
      config.minEdgeByKind = { '5m': th.minEdge };
      const slow = (await edgeSim('5m', ds, spec, { fetch: fetchStub() })).calls;
      const pick = (c: (typeof fast)[number]) => [c.slug, c.grade, c.direction, c.publishedSec, c.entryPess, c.pnlPess];
      expect(fast.length).toBeGreaterThan(3);
      expect(fast.map(pick).sort()).toEqual(slow.map(pick).sort());
    });
  }
});

/** Synthetic validation windows: each window's read p wins with probability p, at a 0.5 ask. */
function synthetic(nWindows: number, seed: number, winBias = 0): TuneWindow[] {
  const r = rng(seed);
  const out: TuneWindow[] = [];
  for (let k = 0; k < nWindows; k++) {
    const start = S0 + k * 300;
    const q = 0.5 + 0.35 * r();
    const agree = Math.round(10 + 18 * (q - 0.5) / 0.35 + (r() - 0.5) * 6);
    const won = r() < Math.min(1, q + winBias);
    out.push({
      slug: `w${k}`, start, day: new Date(start * 1000).toISOString().slice(0, 10), outcome: won ? 'UP' : 'DOWN',
      rows: [{ tSec: start + 5, p: q, direction: 'UP', agree, ask: 0.5, entryOpt: 0.5, entryPess: 0.51 }],
    });
  }
  return out;
}

/** A coarser grid than the CLI's, so the test stays fast. */
const step = (lo: number, hi: number, d: number) => Array.from({ length: Math.round((hi - lo) / d) + 1 }, (_, i) => Math.round((lo + i * d) * 1000) / 1000);
const GRID: Grid = {
  bMinP: step(0.54, 0.7, 0.02), bAgree: step(12, 24, 2), minEdge: step(0, 0.1, 0.02), aMinP: step(0.58, 0.82, 0.02), aAgree: step(14, 28, 2),
};

describe('tune', () => {
  it('chooses B / minEdge that meet every constraint, with A and A+ above B and every grade in its band', () => {
    const valid = synthetic(2016, 3); // 7 days of 5m windows
    const res = tune('5m', valid, GRID);
    expect(res.bandMode).toBe('strict');
    const g = res.chosen.grades;
    expect(g.A.minP).toBeGreaterThan(g.B.minP);
    expect(g['A+'].minP).toBeGreaterThan(g.A.minP);
    expect(agreeCount(g.A.minAgree)).toBeGreaterThanOrEqual(agreeCount(g.B.minAgree));
    expect(agreeCount(g['A+'].minAgree)).toBeGreaterThanOrEqual(agreeCount(g.A.minAgree));
    const sim = simulate(valid, res.chosen);
    const m = metrics(sim.calls, 7);
    expect(m.perWeek).toBeGreaterThanOrEqual(MIN_CALLS_PER_WEEK);
    expect(m.win).toBeGreaterThanOrEqual(MIN_SHOWN_WIN);
    for (const s of SHOWN) {
      const b = metrics(sim.calls.filter((c) => c.grade === s), 7);
      expect(b.win).toBeGreaterThanOrEqual(BANDS[s][0]);
      if (BANDS[s][1] < 1) expect(b.win).toBeLessThan(BANDS[s][1]);
      expect(res.bandsValid[s].n).toBe(b.n);
    }
    // Deterministic: the same data gives the same choice.
    expect(tune('5m', valid, GRID).chosen).toEqual(res.chosen);
  });

  it('keeps the shared defaults when no thresholds can meet the constraints', () => {
    const losing = synthetic(600, 4, -1); // every call loses
    const res = tune('15m', losing, GRID);
    expect(res.bandMode).toBe('default');
    expect(res.chosen).toEqual(sharedDefaults());
  });
});
