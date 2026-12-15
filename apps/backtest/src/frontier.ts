/**
 * One-off study (not a shipped command): the real trade-off between how often a top-grade call
 * fires and how often it wins. Same out-of-sample setup as `tune` / experimentA: model trained
 * before CALIB_FROM, calibrated to VALID_FROM, judged on VALID_FROM..end against Polymarket's own
 * results. For every bar (min win chance x min indicator agreement) and every latest call time it
 * takes the FIRST second in the window that clears the bar (as the live engine does) and reports
 * calls/day, win rate, average entry and profit per $1 at the pessimistic entry 10 s later.
 * Run: npx tsx apps/backtest/src/frontier.ts
 */
import type { MarketKind } from '@dexup/core';
import { config, takerFee } from '@dexup/core';
import { availableParallelism } from 'node:os';
import { writeFileSync } from 'node:fs';
import { availableDates, loadDataset } from './datasetFiles';
import { PATHS } from './paths';
import { NV, type TuneWindow, prepareWindows, worthItWith } from './tune';
import { DEFAULT_TRAIN } from './train';
import { subset, trainAndCalibrate } from './walkForward';

const CALIB_FROM = '2026-12-03';
const VALID_FROM = '2026-12-07';

interface Cell {
  kind: MarketKind; minP: number; minAgree: number; latestSec: number; edgeGate: boolean;
  calls: number; perDay: number; wins: number; settled: number; winRate: number;
  avgEntry: number; roi: number; medianSec: number;
}

const pnl = (entry: number, won: boolean | 'VOID'): number => {
  const cost = entry + takerFee(entry);
  return won === 'VOID' ? 0.5 / cost - 1 : won ? 1 / cost - 1 : -1;
};

function run(kind: MarketKind, windows: TuneWindow[], days: number, minP: number, minAgree: number, latestSec: number, edgeGate: boolean): Cell {
  const minEdge = config.minEdgeByKind[kind] ?? config.minEdge;
  let calls = 0, wins = 0, settled = 0, entrySum = 0, pnlSum = 0;
  const secs: number[] = [];
  for (const w of windows) {
    for (const r of w.rows) {
      const sec = r.tSec - w.start;
      if (sec > latestSec) break;
      if (r.p < minP || r.agree / NV < minAgree) continue;
      if (edgeGate && (r.ask === null || !worthItWith(r.p, r.ask, minEdge))) continue;
      if (r.entryPess === null) break;
      const won = w.outcome === 'VOID' ? 'VOID' : w.outcome === r.direction;
      calls++;
      entrySum += r.entryPess;
      pnlSum += pnl(r.entryPess, won);
      secs.push(sec);
      if (won !== 'VOID') { settled++; if (won) wins++; }
      break;
    }
  }
  secs.sort((a, b) => a - b);
  return {
    kind, minP, minAgree, latestSec, edgeGate, calls, perDay: calls / days, wins, settled,
    winRate: settled ? wins / settled : NaN, avgEntry: calls ? entrySum / calls : NaN, roi: calls ? pnlSum / calls : NaN,
    medianSec: secs.length ? secs[Math.floor(secs.length / 2)]! : NaN,
  };
}

async function main(): Promise<void> {
  const all = availableDates(PATHS.bars);
  const train = all.filter((d) => d < CALIB_FROM);
  const calib = all.filter((d) => d >= CALIB_FROM && d < VALID_FROM);
  const judge = all.filter((d) => d >= VALID_FROM);
  console.log(`train ${train[0]}..${train.at(-1)}, calib ${calib[0]}..${calib.at(-1)}, judged ${judge[0]}..${judge.at(-1)}`);
  const cells: Cell[] = [];
  for (const kind of ['5m', '15m'] as MarketKind[]) {
    const ds = await loadDataset(kind, [...train, ...calib, ...judge], 5, {
      barsDir: PATHS.bars, cacheDir: PATHS.cache, workers: Math.max(1, availableParallelism() - 1),
    });
    const spec = trainAndCalibrate(kind, subset(ds, train), subset(ds, calib), DEFAULT_TRAIN, `${kind}-frontier`);
    const { windows, skipped } = await prepareWindows(kind, subset(ds, judge), spec, {});
    const days = new Set(windows.map((w) => w.day)).size;
    const maxSec = Math.max(...windows.flatMap((w) => w.rows.map((r) => r.tSec - w.start)));
    console.log(`${kind}: ${windows.length} windows over ${days} days (${skipped} skipped), rows to ${maxSec}s`);
    const latest = [...new Set([30, 60, config.cutoffSec[kind], maxSec])].filter((s) => s <= maxSec).sort((a, b) => a - b);
    for (const minP of [0.6, 0.62, 0.64, 0.66, 0.68, 0.7, 0.72, 0.74, 0.76, 0.78, 0.8, 0.82, 0.85])
      for (const minAgree of [0, 0.6, 0.65, 0.709, 0.75, 0.8])
        for (const latestSec of latest)
          for (const edgeGate of [true, false]) cells.push(run(kind, windows, days, minP, minAgree, latestSec, edgeGate));
  }
  const out = `${PATHS.cache}/frontier.json`;
  writeFileSync(out, JSON.stringify(cells, null, 1));
  console.log(`wrote ${cells.length} cells to ${out}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
