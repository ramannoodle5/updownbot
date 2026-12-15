/**
 * One-off study (not a shipped command): for the live 5m burst call, does a "switch" exit (sell when
 * Bitcoin turns against the call) make more than holding to $1/$0? Same data and costs as exits.ts. Entry and exits use Polymarket's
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


/** Normal-minute size at the call (same 30-minute window as the burst). */
function sigma(i: number): number {
  let s = 0, s2 = 0, m = 0;
  for (let k = i - 30 * 60 + 60; k <= i; k += 60) {
    const r = Math.log(close[k]! / close[k - 60]!);
    s += r; s2 += r * r; m++;
  }
  return Math.sqrt(Math.max(s2 / m - (s / m) ** 2, 1e-12));
}
type Sig = (c: { i0: number; sgn: number; sd: number }, T: number) => boolean;
const rules: { name: string; sig: Sig | null }[] = [{ name: 'hold to the close', sig: null }];
for (const k of [0, 0.5, 1, 1.5]) rules.push({ name: `Bitcoin ${k} normal minutes on the wrong side of the line`, sig: (c, T) => c.sgn * Math.log(close[c.i0 + T]! / close[c.i0]!) < -k * c.sd });
for (const k of [1, 1.5, 2]) rules.push({ name: `Bitcoin moves ${k}x a normal minute against the call in a minute`, sig: (c, T) => c.sgn * Math.log(close[c.i0 + T]! / close[c.i0 + T - 60]!) < -k * c.sd });
for (const k of [1.75, 2, 2.5]) rules.push({ name: `a ${k}x burst against the call (normal minute measured at the check, as live)`, sig: (c, T) => c.sgn * z(c.i0 + T) <= -k });
for (const k of [0.5, 1]) rules.push({ name: `wrong side by ${k} AND a ${1}x minute against`, sig: (c, T) => c.sgn * Math.log(close[c.i0 + T]! / close[c.i0]!) < -k * c.sd && c.sgn * Math.log(close[c.i0 + T]! / close[c.i0 + T - 60]!) < -1 * c.sd });

const lines: string[] = [];
for (const slip of [0.02, 0.05]) {
  lines.push(`\n### 5m burst calls ${FROM} on, sells ${Math.round(slip * 100)}¢ under the minute price (+ fee)`,
    '| exit rule | calls | sold early | of those, would have won | profit per $1 |', '|---|---|---|---|---|');
  for (const r of rules) {
    let n = 0, pnl = 0, early = 0, earlyWon = 0;
    for (const c of calls) {
      const raw = bucketPrice(c.hist, c.start + 40);
      if (raw === null) continue;
      const entry = Math.min(0.99, raw + 0.094);
      if (entry > 0.85) continue;
      const cost = entry + takerFee(entry);
      const i0 = c.start - t0;
      const ctx = { i0, sgn: c.dir === 'UP' ? 1 : -1, sd: sigma(i0 + 30) };
      let value: number | null = null;
      if (r.sig) for (const T of [60, 120, 180, 240]) {
        if (!r.sig(ctx, T)) continue;
        const p = bucketPrice(c.hist, c.start + T);
        if (p === null) continue;
        const px = Math.max(0.01, p - slip);
        value = px - takerFee(px);
        break;
      }
      const won = c.outcome === c.dir;
      const settle = c.outcome === 'VOID' ? 0.5 : won ? 1 : 0;
      n++;
      if (value !== null) { early++; if (won) earlyWon++; }
      pnl += (value ?? settle) / cost - 1;
    }
    const pc = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;
    lines.push(`| ${r.name} | ${n} | ${early} | ${earlyWon} | **${pc(pnl / n)}** |`);
  }
}
const report = lines.join('\n');
console.log(report);
writeFileSync(join(PATHS.cache, 'switch-exits.md'), report);
