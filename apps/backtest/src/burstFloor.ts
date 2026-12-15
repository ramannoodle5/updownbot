/**
 * One-off study (not a shipped command): how many 5m burst calls a day each threshold gives, and
 * how often they win, on Polymarket's own results with the bot's real fill cost (+9.4c), held to
 * the close. Split Dec 7-10 / Dec 11-13 to see whether a threshold holds up on days it was not
 * picked on. Run: npx tsx apps/backtest/src/burstFloor.ts
 */
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { burstWinRate, takerFee } from '@dexup/core';
import { readBars } from './buildBars';
import { availableDates } from './datasetFiles';
import { PATHS } from './paths';
import { bucketPrice, gammaMarket, mapLimit, priceHistory, type PricePoint } from './polymarket';

const FROM = '2026-12-07';
const DAY = 86_400;
const dates = availableDates(PATHS.bars).filter((d) => d >= '2026-12-05');
const t0 = Date.parse(`${dates[0]}T00:00:00Z`) / 1000;
const close = new Float64Array(dates.length * DAY);
{
  let last = NaN;
  for (const d of dates) {
    const bars = readBars(join(PATHS.bars, `${d}.bin`));
    const base = Date.parse(`${d}T00:00:00Z`) / 1000 - t0;
    let bi = 0;
    for (let s = 0; s < DAY; s++) {
      while (bi < bars.length && bars[bi]!.t - t0 < base + s) bi++;
      if (bi < bars.length && bars[bi]!.t - t0 === base + s) last = bars[bi]!.c;
      close[base + s] = last;
    }
  }
}
/** Same as core burstZ / turns.ts sigma1m. */
function z(i: number): number {
  let s = 0, s2 = 0, m = 0;
  for (let k = i - 30 * 60 + 60; k <= i; k += 60) {
    const r = Math.log(close[k]! / close[k - 60]!);
    s += r; s2 += r * r; m++;
  }
  return Math.log(close[i]! / close[i - 60]!) / Math.sqrt(Math.max(s2 / m - (s / m) ** 2, 1e-12));
}

const pm = { cacheDir: join(PATHS.cache, 'polymarket'), retries: 2 };
interface Call { start: number; dir: 'UP' | 'DOWN'; outcome: 'UP' | 'DOWN' | 'VOID'; hist: PricePoint[] }
const fromIdx = Date.parse(`${FROM}T00:00:00Z`) / 1000 - t0;
const cands: { start: number; dir: 'UP' | 'DOWN'; z: number }[] = [];
const lastIdx = close.length;
for (let s = Math.ceil(fromIdx / 300) * 300; s + 300 < lastIdx; s += 300) {
  const v = z(s + 30);
  if (Number.isFinite(v) && Math.abs(v) >= 1) cands.push({ start: s + t0, dir: v > 0 ? 'UP' : 'DOWN', z: Math.abs(v) });
}
interface Got { start: number; dir: 'UP' | 'DOWN'; z: number; outcome: 'UP' | 'DOWN' | 'VOID'; hist: PricePoint[] }
const got: Got[] = [];
await mapLimit(cands, 8, async (c) => {
  const m = await gammaMarket(`btc-updown-5m-${c.start}`, pm);
  if (!m || m.outcome === null) return;
  const hist = await priceHistory(c.dir === 'UP' ? m.upTokenId : m.downTokenId, c.start - 120, c.start + 360, pm);
  if (hist?.length) got.push({ ...c, outcome: m.outcome, hist });
});
const SPLIT = Date.parse('2026-12-11T00:00:00Z') / 1000;
const days = (lastIdx - fromIdx) / DAY;
const daysA = (SPLIT - (fromIdx + t0)) / DAY, daysB = days - daysA;
const pc = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;
function stats(list: Got[], d: number): string {
  let n = 0, w = 0, settled = 0, pnl = 0, e = 0;
  for (const c of list) {
    const raw = bucketPrice(c.hist, c.start + 40);
    if (raw === null) continue;
    const entry = Math.min(0.99, raw + 0.094);
    if (entry > 0.85) continue;
    const won = c.outcome === c.dir;
    n++; e += entry;
    if (c.outcome !== 'VOID') { settled++; if (won) w++; }
    pnl += (c.outcome === 'VOID' ? 0.5 : won ? 1 : 0) / (entry + takerFee(entry)) - 1;
  }
  return n ? `${(w / settled * 100).toFixed(1)}% · ${(n / d).toFixed(1)}/day · ${Math.round(e / n * 100)}c · ${pc(pnl / n)}` : '-';
}
const lines = [`### 5m burst calls at 0:30, Polymarket results, entry +9.4c, held to the close (${days.toFixed(1)} days)`,
  '| burst at least | ALL: win · calls/day · avg entry · profit per $1 | Dec 7-10 | Dec 11-13 |', '|---|---|---|---|'];
for (const k of [1, 1.25, 1.5, 1.6, 1.7, 1.75, 1.8, 1.9, 2, 2.25, 2.5]) {
  const l = got.filter((c) => c.z >= k);
  lines.push(`| ${k} | **${stats(l, days)}** | ${stats(l.filter((c) => c.start < SPLIT), daysA)} | ${stats(l.filter((c) => c.start >= SPLIT), daysB)} |`);
}
// The live price check (p from the burst level; the live ask runs about GAP over the price history).
const GAP = Number(process.env.GAP ?? 0.094);
const passes = (c: Got): boolean | null => {
  const ask = bucketPrice(c.hist, c.start + 30);
  if (ask === null) return null;
  const a = Math.min(0.99, ask + GAP);
  return a <= 0.85 && burstWinRate(c.z) - a - takerFee(a) >= 0.03 - 1e-9;
};
lines.push('', '### The live price check (3% edge at 0:30) on bursts of 1x or more', '| bursts | ALL | Dec 7-10 | Dec 11-13 |', '|---|---|---|---|');
for (const [name, keep] of [['pass the check', true], ['skipped by the check', false]] as const) {
  const l = got.filter((c) => passes(c) === keep);
  lines.push(`| ${name} | **${stats(l, days)}** | ${stats(l.filter((c) => c.start < SPLIT), daysA)} | ${stats(l.filter((c) => c.start >= SPLIT), daysB)} |`);
}
const report = lines.join('\n');
console.log(report);
writeFileSync(join(PATHS.cache, 'burst-floor.md'), report);
