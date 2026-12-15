/**
 * One-off study (not a shipped command): the 5m MODEL rule (the A+ grade that ran live Dec 14) on
 * the same footing as burstFloor.ts, so the two can be compared: Polymarket's own results, entry at
 * the bot's real fill cost (+9.4c over the price history 10 s after the call), skipped above 85c,
 * held to the close. Model trained before 2026-12-03, calibrated Dec 3-6, judged Dec 7 on (out of
 * sample), first second in 0:05..1:00 that clears the bar, as the live engine does.
 * Run: npx tsx apps/backtest/src/modelFloor.ts
 */
import type { MarketKind } from '@dexup/core';
import { config, takerFee } from '@dexup/core';
import { availableParallelism } from 'node:os';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { availableDates, loadDataset } from './datasetFiles';
import { ASK_SPREAD } from './edgeSim';
import { PATHS } from './paths';
import { NV, type TuneWindow, prepareWindows, worthItWith } from './tune';
import { DEFAULT_TRAIN } from './train';
import { subset, trainAndCalibrate } from './walkForward';

const CALIB_FROM = '2026-12-03';
const VALID_FROM = '2026-12-07';
const SPLIT = Date.parse('2026-12-11T00:00:00Z') / 1000;
const FILL = 0.094;
const kind: MarketKind = '5m';

interface Rule { minP: number; minAgree: number; edge: boolean }

function stats(windows: TuneWindow[], days: number, r: Rule): string {
  let n = 0, w = 0, settled = 0, pnl = 0, e = 0;
  for (const win of windows) {
    for (const row of win.rows) {
      const sec = row.tSec - win.start;
      if (sec < config.earliestSec) continue;
      if (sec > config.cutoffSec[kind]) break;
      if (row.p < r.minP || row.agree / NV < r.minAgree) continue;
      if (r.edge && (row.ask === null || !worthItWith(row.p, row.ask, config.minEdgeByKind[kind] ?? config.minEdge))) continue;
      if (row.entryPess === null) break;
      const entry = Math.min(0.99, row.entryPess - ASK_SPREAD + FILL);
      if (entry > config.maxAsk) break;
      const won = win.outcome === row.direction;
      n++; e += entry;
      if (win.outcome !== 'VOID') { settled++; if (won) w++; }
      const cost = entry + takerFee(entry);
      pnl += (win.outcome === 'VOID' ? 0.5 : won ? 1 : 0) / cost - 1;
      break;
    }
  }
  if (!n) return '-';
  const pc = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;
  return `${(w / settled * 100).toFixed(1)}% · ${(n / days).toFixed(1)}/day · ${Math.round(e / n * 100)}c · ${pc(pnl / n)}`;
}

async function main(): Promise<void> {
  const all = availableDates(PATHS.bars);
  const train = all.filter((d) => d < CALIB_FROM);
  const calib = all.filter((d) => d >= CALIB_FROM && d < VALID_FROM);
  const judge = all.filter((d) => d >= VALID_FROM);
  console.log(`train ${train[0]}..${train.at(-1)}, calib ${calib[0]}..${calib.at(-1)}, judged ${judge[0]}..${judge.at(-1)}`);
  const ds = await loadDataset(kind, [...train, ...calib, ...judge], 5, {
    barsDir: PATHS.bars, cacheDir: PATHS.cache, workers: Math.max(1, availableParallelism() - 1),
  });
  const spec = trainAndCalibrate(kind, subset(ds, train), subset(ds, calib), DEFAULT_TRAIN, `${kind}-modelfloor`);
  const { windows } = await prepareWindows(kind, subset(ds, judge), spec, {});
  const days = judge.length;
  const a = windows.filter((x) => x.start < SPLIT), b = windows.filter((x) => x.start >= SPLIT);
  const daysA = new Set(a.map((x) => x.day)).size, daysB = new Set(b.map((x) => x.day)).size;
  const lines = [
    `### 5m model calls by 1:00, Polymarket results, entry +9.4c, skip above 85c, held to the close (judged ${judge[0]}..${judge.at(-1)}, ${days} days, out of sample)`,
    '| win chance at least | agree | price check | ALL: win · calls/day · avg entry · profit per $1 | Dec 7-10 | Dec 11+ |', '|---|---|---|---|---|---|',
  ];
  for (const minP of [0.7, 0.72, 0.74, 0.76, 0.78, 0.8, 0.82])
    for (const edge of [true, false]) {
      const r = { minP, minAgree: 0.709, edge };
      lines.push(`| ${minP} | 22/31 | ${edge ? 'on' : 'off'} | **${stats(windows, days, r)}** | ${stats(a, daysA, r)} | ${stats(b, daysB, r)} |`);
    }
  const report = lines.join('\n');
  console.log(report);
  writeFileSync(join(PATHS.cache, 'model-floor.md'), report);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
