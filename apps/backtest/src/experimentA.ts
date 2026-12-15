/**
 * One-off experiment (not a shipped command): does (1) a higher 5m A win-chance bar or (2) skipping
 * A calls when Polymarket's price disagrees (ask below a floor) improve A without hurting A+?
 * Same out-of-sample setup as `tune`: model trained before --calib-from, calibrated to --valid-from,
 * judged on --valid-from..--to. Run: npx tsx apps/backtest/src/experimentA.ts
 */
import type { MarketKind } from '@dexup/core';
import { config, takerFee } from '@dexup/core';
import { availableDates, loadDataset } from './datasetFiles';
import type { SimCall } from './edgeSim';
import { PATHS } from './paths';
import { type GradeTable, type TuneWindow, gradeWith, prepareWindows, worthItWith } from './tune';
import { DEFAULT_TRAIN } from './train';
import { subset, trainAndCalibrate } from './walkForward';
import { availableParallelism } from 'node:os';

const CALIB_FROM = '2026-12-03';
const VALID_FROM = '2026-12-07';

interface Variant {
  name: string;
  /** Grade table override for this market (default: the live config). */
  grades?: (g: GradeTable) => GradeTable;
  /** A calls need the ask of the called side at or above this. Below it the read is skipped (keep watching). */
  aFloor?: number;
}

const pnlOf = (entry: number, won: boolean | 'VOID'): number => {
  const cost = entry + takerFee(entry);
  return won === 'VOID' ? 0.5 / cost - 1 : won ? 1 / cost - 1 : -1;
};

function simulate(windows: TuneWindow[], grades: GradeTable, minEdge: number, aFloor: number | undefined): SimCall[] {
  const calls: SimCall[] = [];
  for (const w of windows) {
    for (const r of w.rows) {
      const grade = gradeWith(grades, r.p, r.agree);
      if (grade === 'C' || grade === 'D') continue;
      if (r.ask === null || !worthItWith(r.p, r.ask, minEdge)) continue;
      if (grade === 'A' && aFloor !== undefined && r.ask < aFloor) continue;
      if (r.entryOpt === null || r.entryPess === null) break;
      const won = w.outcome === 'VOID' ? 'VOID' : w.outcome === r.direction;
      calls.push({
        slug: w.slug, direction: r.direction, grade, p: r.p, publishedSec: r.tSec, secToPublish: r.tSec - w.start,
        askAtPublish: r.ask, entryOpt: r.entryOpt, entryPess: r.entryPess, outcome: w.outcome,
        pnlOpt: pnlOf(r.entryOpt, won), pnlPess: pnlOf(r.entryPess, won),
      });
      break;
    }
  }
  return calls;
}

function row(label: string, calls: SimCall[], days: number): string {
  const d = calls.filter((c) => c.outcome !== 'VOID');
  const w = d.filter((c) => c.outcome === c.direction).length;
  const sum = (f: (c: SimCall) => number) => calls.reduce((a, c) => a + f(c), 0);
  const pct = (v: number) => (Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : '–');
  return `| ${label} | ${calls.length} | ${(calls.length / days).toFixed(0)} | ${pct(w / d.length)} | ${pct(sum((c) => c.entryPess) / calls.length)} | ${pct(sum((c) => c.pnlPess) / calls.length)} | ${pct(sum((c) => c.pnlOpt) / calls.length)} | ${sum((c) => c.pnlPess).toFixed(1)} |`;
}

async function main(): Promise<void> {
  const all = availableDates(PATHS.bars);
  const train = all.filter((d) => d < CALIB_FROM);
  const calib = all.filter((d) => d >= CALIB_FROM && d < VALID_FROM);
  const judge = all.filter((d) => d >= VALID_FROM);
  console.log(`train ${train[0]}..${train.at(-1)}, calib ${calib[0]}..${calib.at(-1)}, judged ${judge[0]}..${judge.at(-1)}`);
  const out: string[] = [];
  for (const kind of ['5m', '15m'] as MarketKind[]) {
    const ds = await loadDataset(kind, [...train, ...calib, ...judge], 5, {
      barsDir: PATHS.bars, cacheDir: PATHS.cache, workers: Math.max(1, availableParallelism() - 1),
    });
    const spec = trainAndCalibrate(kind, subset(ds, train), subset(ds, calib), DEFAULT_TRAIN, `${kind}-expA`);
    const { windows, skipped } = await prepareWindows(kind, subset(ds, judge), spec, {});
    const days = new Set(windows.map((w) => w.day)).size;
    const live = config.gradesByKind[kind]!;
    const minEdge = config.minEdgeByKind[kind] ?? config.minEdge;
    const withAp = (p: number) => (g: GradeTable): GradeTable => ({ ...g, A: { ...g.A, minP: p } });
    const variants: Variant[] = [
      { name: 'live now' },
      ...(kind === '5m' ? [0.64, 0.66, 0.68].map((p) => ({ name: `fix 1: A needs ${Math.round(p * 100)}%`, grades: withAp(p) })) : []),
      ...[0.5, 0.55, 0.6, 0.65].map((f) => ({ name: `fix 2: skip A under ${Math.round(f * 100)}¢`, aFloor: f })),
      ...(kind === '5m' ? [0.55, 0.6].map((f) => ({ name: `both: 66% + under ${Math.round(f * 100)}¢`, grades: withAp(0.66), aFloor: f })) : []),
    ];
    out.push(`## ${kind}: ${windows.length} windows over ${days} days (${skipped} skipped)`, '');
    for (const g of ['A+', 'A', 'B', 'All'] as const) {
      out.push(`### ${kind} ${g}`, '', '| Variant | Calls | Per day | Win | Avg entry | ROI pess | ROI opt | $ per $1 (pess) |', '|---|---|---|---|---|---|---|---|');
      for (const v of variants) {
        const calls = simulate(windows, v.grades ? v.grades(live) : live, minEdge, v.aFloor);
        out.push(row(v.name, g === 'All' ? calls : calls.filter((c) => c.grade === g), days));
      }
      out.push('');
    }
  }
  console.log(out.join('\n'));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
