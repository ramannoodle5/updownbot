/**
 * One-off study: each model input on its own. When its vote is strong, how often does the window
 * go the way it points? Below 50% means it is a turn signal (the bot should read it the other way).
 * Uses the cached dataset (every 5 s of every window), our exchange label. Tune days vs judged days.
 * Run: npx tsx apps/backtest/src/indicatorReport.ts
 */
import { FEATURE_NAMES, type MarketKind } from '@dexup/core';
import { writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { dateOf } from './dataset';
import { availableDates, loadDataset } from './datasetFiles';
import { PATHS } from './paths';

const JUDGE_FROM = '2026-12-07';
const lines: string[] = [];
for (const kind of ['5m', '15m'] as MarketKind[]) {
  const ds = await loadDataset(kind, availableDates(PATHS.bars), 5, {
    barsDir: PATHS.bars, cacheDir: PATHS.cache, workers: Math.max(1, availableParallelism() - 1),
  });
  const len = kind === '5m' ? 300 : 900;
  const early = kind === '5m' ? 60 : 180;
  lines.push(`\n## ${kind}: first ${early}s of each window (when calls are allowed); vote strength >= 0.5 and >= 0.8`,
    '| input | tune win (>=0.5) | JUDGED win (>=0.5) | share of seconds | JUDGED win (>=0.8) | share | reads as |', '|---|---|---|---|---|---|---|');
  const rows = FEATURE_NAMES.map((name, j) => {
    const c = { t5: [0, 0], j5: [0, 0], j8: [0, 0], all: 0, alljudge: 0 };
    for (let i = 0; i < ds.meta.length; i++) {
      const m = ds.meta[i]!;
      const sec = m.tSec % len;
      if (sec > early) continue;
      const judge = dateOf(m.tSec) >= JUDGE_FROM;
      const x = ds.X[i]![j]!;
      const y = ds.y[i]!;
      if (judge) c.alljudge++; else c.all++;
      if (Math.abs(x) >= 0.5) {
        const won = (x > 0) === (y === 1) ? 1 : 0;
        const b = judge ? c.j5 : c.t5;
        b[0]! += won; b[1]! += 1;
      }
      if (judge && Math.abs(x) >= 0.8) { c.j8[0]! += (x > 0) === (y === 1) ? 1 : 0; c.j8[1]! += 1; }
    }
    return { name, ...c };
  });
  const p = (b: number[]) => (b[1] ? (b[0]! / b[1]!) * 100 : NaN);
  rows.sort((a, b) => Math.abs(p(b.j5) - 50) - Math.abs(p(a.j5) - 50));
  for (const r of rows) {
    const jw = p(r.j5);
    const verdict = !Number.isFinite(jw) ? 'never strong' : jw >= 52 ? 'keep going (trend)' : jw <= 48 ? 'TURN (read it backwards)' : 'coin flip';
    lines.push(`| ${r.name} | ${p(r.t5).toFixed(1)}% | **${jw.toFixed(1)}%** | ${((r.j5[1]! / Math.max(1, r.alljudge)) * 100).toFixed(0)}% | ${p(r.j8).toFixed(1)}% | ${((r.j8[1]! / Math.max(1, r.alljudge)) * 100).toFixed(0)}% | ${verdict} |`);
  }
}
const report = lines.join('\n');
console.log(report);
writeFileSync(join(PATHS.cache, 'indicators.md'), report);
