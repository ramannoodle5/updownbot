/**
 * One-off study (not a shipped command): for the live 5m burst call (>= 2 normal minutes at 0:30),
 * does selling before the close make more than holding to $1/$0? Entry and exits use Polymarket's
 * own price history (one price per minute), result = Polymarket's own outcome, Dec 7-13.
 * Entry = minute price at 0:40 + 9.4¢ (the bot's measured fill cost), skipped above 85¢.
 * A minute's price is treated as known only when that minute ends (no peeking), so exits are
 * checked at 2:00, 3:00 and 4:00; the 4:00-5:00 minute ends at the close.
 * Sells pay `slip` under the minute price plus the taker fee.
 * Run: npx tsx apps/backtest/src/exits.ts
 */
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { takerFee } from '@dexup/core';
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
const cands: { start: number; dir: 'UP' | 'DOWN' }[] = [];
for (let s = Math.ceil(fromIdx / 300) * 300; s + 300 < close.length; s += 300) {
  const v = z(s + 30);
  if (Math.abs(v) >= 2) cands.push({ start: s + t0, dir: v > 0 ? 'UP' : 'DOWN' });
}
const calls: Call[] = [];
await mapLimit(cands, 8, async (c) => {
  const m = await gammaMarket(`btc-updown-5m-${c.start}`, pm);
  if (!m || m.outcome === null) return;
  const hist = await priceHistory(c.dir === 'UP' ? m.upTokenId : m.downTokenId, c.start - 120, c.start + 360, pm);
  if (hist?.length) calls.push({ ...c, outcome: m.outcome, hist });
});
calls.sort((a, b) => a.start - b.start);

interface Rule { name: string; tp: number | null; sl: number | null; timeExit: boolean }
const rules: Rule[] = [{ name: 'hold to the close', tp: null, sl: null, timeExit: false }];
for (const tp of [0.8, 0.85, 0.9, 0.95]) rules.push({ name: `sell at ${tp * 100}¢`, tp, sl: null, timeExit: false });
for (const sl of [0.25, 0.35, 0.45]) rules.push({ name: `cut at ${sl * 100}¢`, tp: null, sl, timeExit: false });
for (const tp of [0.85, 0.9]) for (const sl of [0.35, 0.45]) rules.push({ name: `sell at ${tp * 100}¢, cut at ${sl * 100}¢`, tp, sl, timeExit: false });
rules.push({ name: 'sell at 4:00 whatever the price', tp: null, sl: null, timeExit: true });

const lines: string[] = [];
for (const slip of [0.02, 0.05]) {
  lines.push(`\n### 5m burst calls Dec 7-13, sells ${Math.round(slip * 100)}¢ under the minute price (+ fee)`,
    '| exit rule | calls | win at close | sold early | profit per $1 | profit per $1 Dec 11-13 only |', '|---|---|---|---|---|---|');
  for (const r of rules) {
    const acc = [{ n: 0, pnl: 0, early: 0, wins: 0 }, { n: 0, pnl: 0, early: 0, wins: 0 }];
    for (const c of calls) {
      const raw = bucketPrice(c.hist, c.start + 40);
      if (raw === null) continue;
      const entry = Math.min(0.99, raw + 0.094);
      if (entry > 0.85) continue;
      const cost = entry + takerFee(entry);
      let value: number | null = null;
      for (const m of [60, 120, 180]) { // the minute starting at m is known at m + 60
        const p = bucketPrice(c.hist, c.start + m);
        if (p === null) continue;
        const hitTp = r.tp !== null && p >= r.tp;
        const hitSl = r.sl !== null && p <= r.sl;
        const last = r.timeExit && m === 180;
        if (hitTp || hitSl || last) {
          const px = Math.max(0.01, (hitTp ? r.tp! : p) - slip);
          value = px - takerFee(px);
          break;
        }
      }
      const won = c.outcome === c.dir;
      const settle = c.outcome === 'VOID' ? 0.5 : won ? 1 : 0;
      for (const a of c.start >= Date.parse('2026-12-11T00:00:00Z') / 1000 ? [acc[0]!, acc[1]!] : [acc[0]!]) {
        a.n++;
        if (won) a.wins++;
        if (value !== null) a.early++;
        a.pnl += (value ?? settle) / cost - 1;
      }
    }
    const [all, late] = acc as [typeof acc[0], typeof acc[0]];
    const pc = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;
    lines.push(`| ${r.name} | ${all.n} | ${((all.wins / all.n) * 100).toFixed(1)}% | ${((all.early / all.n) * 100).toFixed(0)}% | **${pc(all.pnl / all.n)}** | ${pc(late.pnl / Math.max(1, late.n))} |`);
  }
}
const report = lines.join('\n');
console.log(report);
writeFileSync(join(PATHS.cache, 'exits.md'), report);
