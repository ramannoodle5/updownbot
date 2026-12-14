import {
  type Direction,
  FEATURE_NAMES,
  type GradeRule,
  INDICATORS,
  type MarketKind,
  type ModelSpec,
  config,
  takerFee,
  windowFor,
} from '@dexup/core';
import { type Dataset, dateOf } from './dataset';
import { ASK_SPREAD, type GradeSummary, type SimCall, summarize } from './edgeSim';
import { type Outcome, type PmDeps, bucketPrice, gammaMarket, mapLimit, priceAt, priceHistory } from './polymarket';
import { scoreRow } from './score';
import { fmtRate, wilson } from './stats';
import { trainLogistic } from './train';

/**
 * Per-market grade cutoffs and minEdge, tuned out of sample on the edge simulation.
 *
 * Only the B cutoff and minEdge decide WHICH windows get a call (A and A+ are stricter than B, so
 * a read passes "B or better" exactly when it passes B), so they are chosen first, to maximise the
 * pessimistic ROI on the validation days. A and A+ then only split those calls into grades; they are
 * chosen so each grade's validation win rate sits inside its band, as close to the shared cutoffs
 * as that allows. The test days are never used to choose anything.
 */

export type Shown = 'A+' | 'A' | 'B';
export const SHOWN: readonly Shown[] = ['A+', 'A', 'B'];
export type GradeTable = Record<Shown, GradeRule>;
export interface Thresholds {
  grades: GradeTable;
  minEdge: number;
}

/** Win-rate band of each shown grade (spec §5.4): what the grade means to a customer. */
export const BANDS: Record<Shown, [lo: number, hi: number]> = { 'A+': [0.7, 1], A: [0.64, 0.7], B: [0.58, 0.64] };
/** Minimum calls per week per market. */
export const MIN_CALLS_PER_WEEK = 30;
/** Minimum win rate of all shown (B or better) calls. */
export const MIN_SHOWN_WIN = 0.6;
/** Each shown grade needs this many validation calls for its band check to mean anything. */
export const MIN_GRADE_CALLS = 10;
/** Smoothed validation ROIs this close to the best feasible one count as a tie (closest to shared wins). */
export const NEAR_TIE_ROI = 0.005;

const NV = INDICATORS.length;

/** The agreement count a minAgree fraction requires (core compares agree / NV ≥ minAgree). */
export const agreeCount = (minAgree: number): number => {
  for (let k = 0; k <= NV; k++) if (k / NV >= minAgree) return k;
  return NV + 1;
};
/** A minAgree fraction that requires exactly k of NV indicators (3 decimals, just under k / NV). */
export const agreeFrac = (k: number): number => Math.floor((k / NV) * 1000) / 1000;

/** core gradeOf with an explicit table. */
export function gradeWith(g: GradeTable, p: number, agree: number): Shown | 'C' | 'D' {
  const f = agree / NV;
  if (p >= g['A+'].minP && f >= g['A+'].minAgree) return 'A+';
  if (p >= g.A.minP && f >= g.A.minAgree) return 'A';
  if (p >= g.B.minP && f >= g.B.minAgree) return 'B';
  return p < config.dCutoffP ? 'D' : 'C';
}

/** core worthIt's pass test with an explicit minEdge. */
export const worthItWith = (p: number, ask: number, minEdge: number): boolean =>
  ask <= config.maxAsk && p - ask - takerFee(ask) >= minEdge - 1e-9;

/** One evaluated sample of a window: the read and the called side's prices. */
export interface TuneRow {
  tSec: number;
  p: number;
  direction: Direction;
  agree: number;
  /** Ask of the leaning side at tSec (price + 0.01; null when missing or stale). */
  ask: number | null;
  /** Entry 10 s after tSec: optimistic and pessimistic (see edgeSim). */
  entryOpt: number | null;
  entryPess: number | null;
}

export interface TuneWindow {
  slug: string;
  start: number;
  day: string;
  outcome: Outcome;
  rows: TuneRow[];
}

const withSpread = (p: number | null): number | null => (p === null ? null : Math.min(0.99, p + ASK_SPREAD));

/**
 * Scores every dataset row with `spec` and attaches the Polymarket prices the edge sim uses (same
 * asks, entries and outcomes as edgeSim). Windows not listed, unresolved or without history are
 * dropped and counted.
 */
export async function prepareWindows(
  kind: MarketKind,
  ds: Dataset,
  spec: ModelSpec,
  deps: PmDeps & { concurrency?: number } = {},
): Promise<{ windows: TuneWindow[]; skipped: number }> {
  const bySlug = new Map<string, number[]>();
  ds.meta.forEach((m, i) => {
    const l = bySlug.get(m.slug);
    if (l) l.push(i);
    else bySlug.set(m.slug, [i]);
  });
  const out = await mapLimit([...bySlug.entries()], deps.concurrency ?? 4, async ([slug, idx]): Promise<TuneWindow | null> => {
    const w = windowFor(kind, ds.meta[idx[0]!]!.tSec);
    const market = await gammaMarket(slug, deps);
    if (!market || market.outcome === null) return null;
    const [up, down] = await Promise.all([
      priceHistory(market.upTokenId, w.start - 120, w.end + 60, deps),
      priceHistory(market.downTokenId, w.start - 120, w.end + 60, deps),
    ]);
    if (!up?.length || !down?.length) return null;
    const rows = idx.map((i): TuneRow => {
      const tSec = ds.meta[i]!.tSec;
      const s = scoreRow(spec, ds.X[i]!);
      const hist = s.direction === 'UP' ? up : down;
      const at = tSec + config.entryDelaySec;
      return {
        tSec, p: s.p, direction: s.direction, agree: s.agree,
        ask: withSpread(priceAt(hist, tSec)),
        entryOpt: withSpread(priceAt(hist, at)),
        entryPess: withSpread(bucketPrice(hist, at)),
      };
    });
    rows.sort((a, b) => a.tSec - b.tSec);
    return { slug, start: w.start, day: dateOf(w.start), outcome: market.outcome, rows };
  });
  const windows = out.filter((x): x is TuneWindow => x !== null);
  return { windows, skipped: out.length - windows.length };
}

const pnlOf = (entry: number, outcome: Outcome, direction: Direction): number => {
  const cost = entry + takerFee(entry);
  return outcome === 'VOID' ? 0.5 / cost - 1 : outcome === direction ? 1 / cost - 1 : -1;
};

export interface SimResult {
  windows: number;
  days: number;
  calls: SimCall[];
  /** Calls dropped for want of a fresh entry price at publish + 10 s. */
  noEntry: number;
}

/**
 * The callout state machine over prepared windows with explicit thresholds: the first sample whose
 * grade is A+/A/B and whose ask passes the worth-it filter publishes (at most one per window).
 * Mirrors stepWindow as edgeSim drives it (feeds healthy, a price to beat, every row callable).
 */
export function simulate(windows: TuneWindow[], th: Thresholds): SimResult {
  const calls: SimCall[] = [];
  let noEntry = 0;
  for (const w of windows) {
    for (const r of w.rows) {
      const grade = gradeWith(th.grades, r.p, r.agree);
      if (grade === 'C' || grade === 'D') continue;
      if (r.ask === null || !worthItWith(r.p, r.ask, th.minEdge)) continue;
      if (r.entryOpt === null || r.entryPess === null) noEntry++;
      else {
        calls.push({
          slug: w.slug, direction: r.direction, grade, p: r.p, publishedSec: r.tSec, secToPublish: r.tSec - w.start,
          askAtPublish: r.ask, entryOpt: r.entryOpt, entryPess: r.entryPess, outcome: w.outcome,
          pnlOpt: pnlOf(r.entryOpt, w.outcome, r.direction), pnlPess: pnlOf(r.entryPess, w.outcome, r.direction),
        });
      }
      break;
    }
  }
  return { windows: windows.length, days: new Set(windows.map((w) => w.day)).size, calls, noEntry };
}

export interface Metrics {
  n: number;
  perWeek: number;
  wins: number;
  decided: number;
  win: number;
  roiPess: number;
  roiOpt: number;
}

const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN);
const isWin = (c: SimCall) => c.outcome !== 'VOID' && c.outcome === c.direction;
const decided = (c: SimCall) => c.outcome !== 'VOID';

export function metrics(calls: SimCall[], days: number): Metrics {
  const d = calls.filter(decided).length;
  const w = calls.filter(isWin).length;
  return {
    n: calls.length,
    perWeek: days > 0 ? (calls.length / days) * 7 : 0,
    wins: w,
    decided: d,
    win: d ? w / d : NaN,
    roiPess: mean(calls.map((c) => c.pnlPess)),
    roiOpt: mean(calls.map((c) => c.pnlOpt)),
  };
}

/** A copy of `calls` with each one regraded under `g` (the call set itself does not change). */
const regrade = (calls: SimCall[], agreeOf: Map<string, number>, g: GradeTable): SimCall[] =>
  calls.map((c) => ({ ...c, grade: gradeWith(g, c.p, agreeOf.get(c.slug)!) }));

export interface Grid {
  bMinP: number[];
  bAgree: number[];
  minEdge: number[];
  aMinP: number[];
  aAgree: number[];
}

const range = (lo: number, hi: number, step: number): number[] => {
  const out: number[] = [];
  for (let i = 0; lo + i * step <= hi + 1e-9; i++) out.push(Math.round((lo + i * step) * 1000) / 1000);
  return out;
};

export const DEFAULT_GRID: Grid = {
  bMinP: range(0.54, 0.7, 0.01),
  bAgree: range(12, 24, 1),
  minEdge: range(0, 0.1, 0.01),
  aMinP: range(0.58, 0.82, 0.01),
  aAgree: range(14, 28, 1),
};

export interface Candidate {
  bMinP: number;
  bAgree: number;
  minEdge: number;
  m: Metrics;
  /** Mean pessimistic ROI over this cell and its grid neighbours (±1 step in each dimension) with ≥ MIN_GRADE_CALLS calls. */
  smoothRoi: number;
}

export interface TuneResult {
  kind: MarketKind;
  chosen: Thresholds;
  /** 'strict': every grade inside its band; 'lower': only the band floors held; 'default': nothing feasible. */
  bandMode: 'strict' | 'lower' | 'default';
  candidate: Candidate | null;
  /** Feasible (B, minEdge) cells, best first (the top few for the report). */
  ranked: Candidate[];
  bandsValid: Record<Shown, Metrics>;
}

/** The shared defaults (config.grades / config.minEdge), never a per-market override. */
export const sharedDefaults = (): Thresholds => ({ grades: structuredClone(config.grades), minEdge: config.minEdge });

/**
 * The A / A+ cutoffs closest to the shared ones that put every grade's validation win rate in its
 * band. A+ ⊂ A-region ⊂ B-region (both cutoffs are dominance regions p ≥ x, agree ≥ k), so each
 * grade's counts come from a precomputed table of dominance counts in O(1) per combination.
 */
function fitUpperGrades(
  calls: SimCall[],
  agreeOf: Map<string, number>,
  b: GradeRule,
  days: number,
  grid: Grid,
  strict: boolean,
): { grades: GradeTable; bands: Record<Shown, Metrics> } | null {
  const def = config.grades;
  const bK = agreeCount(b.minAgree);
  const ps = grid.aMinP.filter((p) => p > b.minP);
  const ks = grid.aAgree.filter((k) => k >= bK);
  if (!ps.length || !ks.length) return null;
  // dom[i][j] = [wins, decided, calls] over calls with p ≥ ps[i] and agree ≥ ks[j].
  const dom = ps.map((p) => ks.map((k) => {
    let w = 0;
    let d = 0;
    let n = 0;
    for (const c of calls) {
      if (c.p < p || agreeOf.get(c.slug)! < k) continue;
      n++;
      if (c.outcome !== 'VOID') {
        d++;
        if (c.outcome === c.direction) w++;
      }
    }
    return [w, d, n] as const;
  }));
  let tw = 0;
  let td = 0;
  for (const c of calls) if (c.outcome !== 'VOID') {
    td++;
    if (c.outcome === c.direction) tw++;
  }
  const ok = (w: number, d: number, band: [number, number]) => {
    if (d < MIN_GRADE_CALLS) return false;
    const r = w / d;
    return r >= band[0] && (!strict || band[1] >= 1 || r < band[1]);
  };
  const dP = (p: number, ref: number) => Math.abs(p - ref);
  const dK = (k: number, ref: GradeRule) => Math.abs(k - agreeCount(ref.minAgree)) / NV;
  let best: { ai: number; aj: number; ti: number; tj: number; d: number; nTop: number } | null = null;
  for (let ai = 0; ai < ps.length; ai++) for (let aj = 0; aj < ks.length; aj++) {
    const [aw, ad] = dom[ai]![aj]!;
    const bw = tw - aw;
    const bd = td - ad;
    if (!ok(bw, bd, BANDS.B)) continue;
    for (let ti = ai + 1; ti < ps.length; ti++) for (let tj = aj; tj < ks.length; tj++) {
      const [w, d, n] = dom[ti]![tj]!;
      if (!ok(w, d, BANDS['A+']) || !ok(aw - w, ad - d, BANDS.A)) continue;
      // Grades must also rank: A+ wins at least as often as A, A as often as B.
      if (!(w / d >= (aw - w) / (ad - d) && (aw - w) / (ad - d) >= bw / bd)) continue;
      const dist = dP(ps[ai]!, def.A.minP) + dP(ps[ti]!, def['A+'].minP) + dK(ks[aj]!, def.A) + dK(ks[tj]!, def['A+']);
      if (!best || dist < best.d - 1e-12 || (Math.abs(dist - best.d) <= 1e-12 && n > best.nTop)) best = { ai, aj, ti, tj, d: dist, nTop: n };
    }
  }
  if (!best) return null;
  const grades: GradeTable = {
    'A+': { minP: ps[best.ti]!, minAgree: agreeFrac(ks[best.tj]!) },
    A: { minP: ps[best.ai]!, minAgree: agreeFrac(ks[best.aj]!) },
    B: b,
  };
  const re = regrade(calls, agreeOf, grades);
  const bands = Object.fromEntries(SHOWN.map((x) => [x, metrics(re.filter((c) => c.grade === x), days)])) as Record<Shown, Metrics>;
  return { grades, bands };
}

/**
 * Chooses a market's thresholds on the validation windows. Constraints: ≥ MIN_CALLS_PER_WEEK calls a
 * week, ≥ MIN_SHOWN_WIN win rate for all shown calls, and each grade's win rate inside its band
 * (strict; if no cell allows that, band floors only; if still none, the shared defaults).
 * Objective: the smoothed pessimistic ROI of the (B cutoff, minEdge) cell.
 */
export function tune(kind: MarketKind, valid: TuneWindow[], grid: Grid = DEFAULT_GRID): TuneResult {
  const days = new Set(valid.map((w) => w.day)).size;
  const agreeOf = new Map<string, number>();
  const cells = new Map<string, Candidate>();
  const key = (i: number, j: number, e: number) => `${i}:${j}:${e}`;
  const keep = new Map<string, SimCall[]>();
  grid.bMinP.forEach((bP, i) =>
    grid.bAgree.forEach((bK, j) =>
      grid.minEdge.forEach((edge, e) => {
        const b: GradeRule = { minP: bP, minAgree: agreeFrac(bK) };
        // Only B matters for which windows call; A/A+ set above every B here.
        const th: Thresholds = { grades: { 'A+': { minP: 2, minAgree: 2 }, A: { minP: 2, minAgree: 2 }, B: b }, minEdge: edge };
        const r = simulate(valid, th);
        cells.set(key(i, j, e), { bMinP: bP, bAgree: bK, minEdge: edge, m: metrics(r.calls, days), smoothRoi: NaN });
        keep.set(key(i, j, e), r.calls);
      }),
    ),
  );
  for (const [k, c] of cells) {
    const [i, j, e] = k.split(':').map(Number) as [number, number, number];
    const near: number[] = [];
    for (const di of [-1, 0, 1]) for (const dj of [-1, 0, 1]) for (const de of [-1, 0, 1]) {
      const n = cells.get(key(i + di, j + dj, e + de));
      if (n && n.m.n >= MIN_GRADE_CALLS && Number.isFinite(n.m.roiPess)) near.push(n.m.roiPess);
    }
    c.smoothRoi = near.length ? mean(near) : NaN;
  }
  const ranked = [...cells.entries()]
    .filter(([, c]) => c.m.perWeek >= MIN_CALLS_PER_WEEK && c.m.win >= MIN_SHOWN_WIN && Number.isFinite(c.smoothRoi))
    .sort((a, b) => b[1].smoothRoi - a[1].smoothRoi);

  // The agreement count of each window's publishing row, per cell: needed to regrade its calls.
  const rowsBySlug = new Map(valid.map((w) => [w.slug, w.rows]));
  const agreeFor = (calls: SimCall[]) => {
    agreeOf.clear();
    for (const c of calls) agreeOf.set(c.slug, rowsBySlug.get(c.slug)!.find((r) => r.tSec === c.publishedSec)!.agree);
  };
  // Distance from the shared B cutoff and minEdge, in grid steps (0.01 in p and edge, 1 indicator).
  const def = config.grades.B;
  const stepsFromShared = (c: Candidate) =>
    Math.abs(c.bMinP - def.minP) / 0.01 + Math.abs(c.bAgree - agreeCount(def.minAgree)) + Math.abs(c.minEdge - config.minEdge) / 0.01;
  for (const strict of [true, false]) {
    let best: { c: Candidate; fit: NonNullable<ReturnType<typeof fitUpperGrades>> } | null = null;
    let top = NaN; // smoothed ROI of the best feasible cell
    for (const [k, c] of ranked) {
      // Cells within NEAR_TIE_ROI of the best feasible one are a tie (well inside the noise): the
      // one closest to the shared cutoffs wins, so a market only moves where the data says so.
      if (best && c.smoothRoi < top - NEAR_TIE_ROI) break;
      if (best && stepsFromShared(c) >= stepsFromShared(best.c)) continue;
      const calls = keep.get(k)!;
      agreeFor(calls);
      const fit = fitUpperGrades(calls, agreeOf, { minP: c.bMinP, minAgree: agreeFrac(c.bAgree) }, days, grid, strict);
      if (!fit) continue;
      if (!best) top = c.smoothRoi;
      best = { c, fit };
    }
    if (best) {
      return {
        kind, chosen: { grades: best.fit.grades, minEdge: best.c.minEdge }, bandMode: strict ? 'strict' : 'lower', candidate: best.c,
        ranked: ranked.slice(0, 10).map(([, x]) => x), bandsValid: best.fit.bands,
      };
    }
  }
  const shared = sharedDefaults();
  const r = simulate(valid, shared);
  const bands = Object.fromEntries(SHOWN.map((s) => [s, metrics(r.calls.filter((c) => c.grade === s), days)])) as Record<Shown, Metrics>;
  return { kind, chosen: shared, bandMode: 'default', candidate: null, ranked: ranked.slice(0, 10).map(([, x]) => x), bandsValid: bands };
}

/**
 * Diagnostic for the horizon scaling of distZ: a one-feature logistic fit of the label on distZ in
 * each third of the time left. distZ divides by ATR·√(minutes left); if that scaling is right the
 * slope is about the same in every third.
 */
export function distZByTimeLeft(ds: Dataset): { label: string; n: number; slope: number; acc: number }[] {
  const iZ = FEATURE_NAMES.indexOf('distZ');
  const iT = FEATURE_NAMES.indexOf('timeLeftFrac');
  const thirds: [string, number, number][] = [['early (most time left)', 2 / 3, 1.01], ['middle', 1 / 3, 2 / 3], ['late', -1, 1 / 3]];
  return thirds.map(([label, lo, hi]) => {
    const idx: number[] = [];
    ds.X.forEach((x, i) => x[iT]! >= lo && x[iT]! < hi && idx.push(i));
    const X = idx.map((i) => Float64Array.of(ds.X[i]![iZ]!));
    const y = Uint8Array.from(idx, (i) => ds.y[i]!);
    const fit = trainLogistic(X, y, { l2: 1e-4, epochs: 300, lr: 0.5 });
    let ok = 0;
    idx.forEach((i, j) => (ds.X[i]![iZ]! >= 0 ? 1 : 0) === y[j] && ok++);
    return { label, n: idx.length, slope: fit.weights[0]!, acc: idx.length ? ok / idx.length : NaN };
  });
}

// ---------- formatting ----------

const pct = (v: number) => (Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : '–');
const ci = (v: [number, number]) => (Number.isFinite(v[0]) ? `${(v[0] * 100).toFixed(1)} to ${pct(v[1])}` : '–');
const fmtTable = (g: GradeTable) =>
  SHOWN.map((s) => `${s} p ≥ ${g[s].minP.toFixed(2)}, agree ≥ ${agreeCount(g[s].minAgree)}/${NV}`).join('; ');

/** One row per grade plus All: n, win rate with its Wilson 95% interval, both ROIs with bootstrap 90% intervals. */
export function resultRows(calls: SimCall[]): string[] {
  const s = summarize(calls) as Record<Shown | 'All', GradeSummary>;
  return (['A+', 'A', 'B', 'All'] as const).map((g) => {
    const x = s[g];
    const band = g === 'All' ? '' : `${pct(BANDS[g][0])}${BANDS[g][1] < 1 ? `–${pct(BANDS[g][1])}` : '+'}`;
    const [lo, hi] = wilson(x.wins, x.wins + x.losses);
    const inBand = g === 'All' || x.calls === 0 ? '' : hi >= BANDS[g][0] && lo < BANDS[g][1] ? 'yes' : 'NO';
    const meanP = mean(calls.filter((c) => g === 'All' || c.grade === g).map((c) => c.p));
    return `| ${g} | ${band} | ${x.calls} | ${pct(meanP)} | ${fmtRate(x.wins, x.wins + x.losses)} | ${inBand} | ${pct(x.roiPess)} (${ci(x.ciPess)}) | ${pct(x.roiOpt)} (${ci(x.ciOpt)}) |`;
  });
}

export const RESULT_HEADER = [
  '| Grade | Band | Calls | Mean p shown | Win rate (95% CI) | CI overlaps band | ROI pessimistic (90% CI) | ROI optimistic (90% CI) |',
  '|---|---|---|---|---|---|---|---|',
];

export { fmtTable };
