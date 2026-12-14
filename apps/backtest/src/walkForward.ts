import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FEATURE_NAMES, type MarketKind, type ModelSpec, parseModelSpec, predictUp } from '@dexup/core';
import { fitIsotonic } from './calibrate';
import { type Dataset, dateOf } from './dataset';
import { type EdgeSimResult, edgeSim } from './edgeSim';
import type { PmDeps } from './polymarket';
import { renderReport } from './report';
import { type TrainOptions, trainLogistic } from './train';

export type FoldUnit = 'month' | 'day';

export interface Period {
  key: string;
  dates: string[];
}

export interface Fold {
  /** Key of the test period (YYYY-MM or YYYY-MM-DD). */
  test: string;
  train: string[];
  calib: string[];
  testDates: string[];
}

/** Consecutive dates grouped into months or days, in order. */
export function periodsOf(dates: string[], unit: FoldUnit): Period[] {
  const out: Period[] = [];
  for (const d of [...dates].sort()) {
    const key = unit === 'month' ? d.slice(0, 7) : d;
    const last = out[out.length - 1];
    if (last?.key === key) last.dates.push(d);
    else out.push({ key, dates: [d] });
  }
  return out;
}

/**
 * Walk-forward folds: for every period from the third on, train on all earlier periods except the
 * one just before, calibrate on the one just before, test on the period. `lastN` keeps the last N.
 */
export function makeFolds(dates: string[], unit: FoldUnit, lastN?: number): Fold[] {
  const p = periodsOf(dates, unit);
  const folds: Fold[] = [];
  for (let i = 2; i < p.length; i++) {
    folds.push({
      test: p[i]!.key,
      train: p.slice(0, i - 1).flatMap((x) => x.dates),
      calib: p[i - 1]!.dates,
      testDates: p[i]!.dates,
    });
  }
  return lastN ? folds.slice(-lastN) : folds;
}

/** Rows whose sample date is in `dates`. */
export function subset(ds: Dataset, dates: string[]): Dataset {
  const want = new Set(dates);
  const idx: number[] = [];
  ds.meta.forEach((m, i) => want.has(dateOf(m.tSec)) && idx.push(i));
  return { X: idx.map((i) => ds.X[i]!), y: Uint8Array.from(idx, (i) => ds.y[i]!), meta: idx.map((i) => ds.meta[i]!) };
}

const uncalibrated = (kind: MarketKind, w: { weights: number[]; bias: number }, version = 'raw'): ModelSpec => ({
  version,
  kind,
  featureNames: [...FEATURE_NAMES],
  weights: w.weights,
  bias: w.bias,
  calib: null,
});

const rawP = (spec: ModelSpec, ds: Dataset): number[] => ds.X.map((x) => predictUp(spec, Array.from(x)));

/** Train on `train`, fit the isotonic map on `calib` predictions. */
export function trainAndCalibrate(kind: MarketKind, train: Dataset, calib: Dataset, opts: TrainOptions, version: string): ModelSpec {
  const raw = uncalibrated(kind, trainLogistic(train.X, train.y, opts), version);
  const c = fitIsotonic(rawP(raw, calib), Array.from(calib.y));
  return parseModelSpec({ ...raw, calib: c.x.length ? c : null });
}

/**
 * The final model: logistic weights fit on ALL rows; the isotonic map is fit on cross-fitted
 * predictions (each period predicted by a model trained without it), so calibration is
 * out-of-sample even though the weights use everything. One period → in-sample calibration.
 */
export function fitModel(ds: Dataset, kind: MarketKind, unit: FoldUnit, opts: TrainOptions, version: string): ModelSpec {
  const dates = [...new Set(ds.meta.map((m) => dateOf(m.tSec)))];
  const periods = periodsOf(dates, unit);
  const full = uncalibrated(kind, trainLogistic(ds.X, ds.y, opts), version);
  const p: number[] = [];
  const y: number[] = [];
  if (periods.length < 2) {
    p.push(...rawP(full, ds));
    y.push(...ds.y);
  } else {
    for (const per of periods) {
      const rest = subset(ds, dates.filter((d) => !per.dates.includes(d)));
      const held = subset(ds, per.dates);
      const m = uncalibrated(kind, trainLogistic(rest.X, rest.y, opts));
      p.push(...rawP(m, held));
      y.push(...held.y);
    }
  }
  const c = fitIsotonic(p, y);
  return parseModelSpec({ ...full, calib: c.x.length ? c : null });
}

export interface FoldResult {
  fold: Fold;
  spec: ModelSpec;
  nTrain: number;
  nCalib: number;
  test: Dataset;
  /** Calibrated P(up) for each test row. */
  pUp: number[];
}

export interface WalkForwardResult {
  kind: MarketKind;
  unit: FoldUnit;
  dates: string[];
  rows: number;
  sampleEverySec: number;
  train: TrainOptions;
  folds: FoldResult[];
  edge: EdgeSimResult | null;
  final: ModelSpec;
}

export interface WalkForwardOptions {
  ds: Dataset;
  unit: FoldUnit;
  lastFolds?: number;
  sampleEverySec: number;
  train: TrainOptions;
  /** Polymarket deps for the edge simulation over every fold's test windows; null skips it. */
  edge: (PmDeps & { concurrency?: number }) | null;
  reportsDir: string;
  modelsDir: string;
  /** Run date, YYYY-MM-DD (UTC). */
  runDate: string;
  log?: (msg: string) => void;
}

/**
 * Monthly (or daily) walk-forward folds, an edge simulation on each fold's test windows with that
 * fold's model, the final fit on all data, then writes `reports/{kind}-{date}.md` and
 * `packages/core/src/models/{kind}.json` (version `{kind}-YYYYMMDD`).
 */
export async function walkForward(kind: MarketKind, o: WalkForwardOptions): Promise<{ report: string; model: string; result: WalkForwardResult }> {
  const log = o.log ?? console.log;
  const dates = [...new Set(o.ds.meta.map((m) => dateOf(m.tSec)))].sort();
  const folds = makeFolds(dates, o.unit, o.lastFolds);
  if (!folds.length) log(`only ${periodsOf(dates, o.unit).length} ${o.unit} periods: no walk-forward fold (need 3)`);

  const results: FoldResult[] = [];
  const edges: EdgeSimResult[] = [];
  for (const f of folds) {
    const train = subset(o.ds, f.train);
    const calib = subset(o.ds, f.calib);
    const test = subset(o.ds, f.testDates);
    const spec = trainAndCalibrate(kind, train, calib, o.train, `${kind}-fold-${f.test}`);
    results.push({ fold: f, spec, nTrain: train.X.length, nCalib: calib.X.length, test, pUp: test.X.map((x) => predictUp(spec, Array.from(x))) });
    log(`fold ${f.test}: train ${train.X.length}, calib ${calib.X.length}, test ${test.X.length}`);
    if (o.edge) {
      edges.push(await edgeSim(kind, test, spec, o.edge));
      log(`fold ${f.test}: edge sim done`);
    }
  }

  const version = `${kind}-${o.runDate.replaceAll('-', '')}`;
  const final = fitModel(o.ds, kind, o.unit, o.train, version);
  const result: WalkForwardResult = {
    kind,
    unit: o.unit,
    dates,
    rows: o.ds.X.length,
    sampleEverySec: o.sampleEverySec,
    train: o.train,
    folds: results,
    edge: o.edge ? mergeEdge(kind, edges) : null,
    final,
  };

  mkdirSync(o.reportsDir, { recursive: true });
  mkdirSync(o.modelsDir, { recursive: true });
  const report = join(o.reportsDir, `${kind}-${o.runDate}.md`);
  writeFileSync(report, renderReport(result));
  const model = join(o.modelsDir, `${kind}.json`);
  writeFileSync(model, `${JSON.stringify(final, null, 2)}\n`);
  return { report, model, result };
}

function mergeEdge(kind: MarketKind, list: EdgeSimResult[]): EdgeSimResult {
  const out: EdgeSimResult = {
    kind,
    windows: 0,
    simulated: 0,
    skippedNoMarket: 0,
    skippedNoHistory: 0,
    noCall: 0,
    byGrade: {
      'A+': { calls: 0, wins: 0, losses: 0, voids: 0, pnl: 0 },
      A: { calls: 0, wins: 0, losses: 0, voids: 0, pnl: 0 },
      B: { calls: 0, wins: 0, losses: 0, voids: 0, pnl: 0 },
    },
    calls: [],
  };
  for (const e of list) {
    out.windows += e.windows;
    out.simulated += e.simulated;
    out.skippedNoMarket += e.skippedNoMarket;
    out.skippedNoHistory += e.skippedNoHistory;
    out.noCall += e.noCall;
    for (const g of ['A+', 'A', 'B'] as const) {
      for (const k of ['calls', 'wins', 'losses', 'voids', 'pnl'] as const) out.byGrade[g][k] += e.byGrade[g][k];
    }
    out.calls.push(...e.calls);
  }
  return out;
}
