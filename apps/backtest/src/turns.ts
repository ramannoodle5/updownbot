/**
 * One-off study (not a shipped command): does calling the TURN (fade a stretched move, or call a
 * confirmed swing high/low) win more often than following the move, as the model does now?
 * Uses raw 1s prices only (no model), so nothing here can be overfitted by training. Outcome =
 * twap60(end) >= twap60(start) on exchange prices (matches Polymarket's result on nearly every
 * window; the Polymarket-price check comes after). Rules are ranked on days before JUDGE_FROM and
 * then shown, unchanged, on JUDGE_FROM.. (the honest number).
 * Run: npx tsx apps/backtest/src/turns.ts
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readBars } from './buildBars';
import { availableDates } from './datasetFiles';
import { PATHS } from './paths';
import { takerFee } from '@dexup/core';
import { bucketPrice, gammaMarket, mapLimit, priceHistory, type PricePoint } from './polymarket';

const JUDGE_FROM = '2026-12-07';
const DAY = 86_400;

// ---- prices: one close per second over every day, gaps filled with the last close ----
const dates = availableDates(PATHS.bars);
const t0 = Date.parse(`${dates[0]}T00:00:00Z`) / 1000;
const n = dates.length * DAY;
const close = new Float64Array(n);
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
const judgeIdx = (Date.parse(`${JUDGE_FROM}T00:00:00Z`) / 1000 - t0);
/** Polymarket's price history only reaches back to about JUDGE_FROM: priced rules are picked on JUDGE_FROM..PRICE_CHECK_FROM and checked after. */
const PRICE_CHECK_FROM = '2026-12-11';
const priceCheckIdx = Date.parse(`${PRICE_CHECK_FROM}T00:00:00Z`) / 1000 - t0;
const pickDays = 4;
const checkDays = dates.filter((d) => d >= PRICE_CHECK_FROM).length;

const twap60 = (i: number): number => {
  let s = 0;
  for (let k = i - 60; k < i; k++) s += close[k]!;
  return s / 60;
};
/** Std dev of 1-minute log returns over the 30 minutes before i (the "normal" move size). */
const sigma1m = (i: number): number => {
  let s = 0, s2 = 0, m = 0;
  for (let k = i - 30 * 60 + 60; k <= i; k += 60) {
    const r = Math.log(close[k]! / close[k - 60]!);
    s += r; s2 += r * r; m++;
  }
  const v = s2 / m - (s / m) ** 2;
  return Math.sqrt(Math.max(v, 1e-12));
};

type Dir = 1 | -1;

/** One pass over the last L minutes: high/low, when, and the low before the high (high before the low). */
const swingMemo = new Map<string, { hi: number; hiAt: number; lo: number; loAt: number; minBeforeHi: number; maxBeforeLo: number }>();
function swing(i: number, L: number) {
  const key = `${i}|${L}`;
  const hit = swingMemo.get(key);
  if (hit) return hit;
  let hi = -Infinity, hiAt = 0, lo = Infinity, loAt = 0, runMin = Infinity, runMax = -Infinity, minBeforeHi = Infinity, maxBeforeLo = -Infinity;
  for (let k = i - L * 60; k <= i; k++) {
    const c = close[k]!;
    runMin = Math.min(runMin, c);
    runMax = Math.max(runMax, c);
    if (c > hi) { hi = c; hiAt = k; minBeforeHi = runMin; }
    if (c < lo) { lo = c; loAt = k; maxBeforeLo = runMax; }
  }
  const v = { hi, hiAt, lo, loAt, minBeforeHi, maxBeforeLo };
  swingMemo.set(key, v);
  return v;
}
interface Rule { name: string; at: number; signal: (i: number, sig: number) => Dir | 0 }

const rules: Rule[] = [];
const DECIDE = [5, 15, 30, 60];
for (const at of DECIDE) {
  // 1) stretch over the last M minutes, measured in normal 1m moves. follow = what the bot does; fade = call the turn.
  for (const M of [1, 3, 5, 10, 15]) {
    for (const Z of [0.5, 1, 1.5, 2, 2.5, 3]) {
      const z = (i: number, sig: number) => Math.log(close[i]! / close[i - M * 60]!) / (sig * Math.sqrt(M));
      rules.push({ name: `follow ${M}m stretch >=${Z}`, at, signal: (i, sig) => { const v = z(i, sig); return v >= Z ? 1 : v <= -Z ? -1 : 0; } });
      rules.push({ name: `fade ${M}m stretch >=${Z}`, at, signal: (i, sig) => { const v = z(i, sig); return v >= Z ? -1 : v <= -Z ? 1 : 0; } });
    }
  }
  // 2) confirmed swing (your chart): within the last L min price made its high (low) N..2 min ago after
  //    a run of >= A normal moves, and has since come back >= B normal moves -> call DOWN (UP).
  for (const L of [10, 20, 30]) {
    for (const A of [1.5, 2.5]) {
      for (const B of [0.5, 1, 1.5]) {
        for (const N of [3, 6]) {
          rules.push({
            name: `swing L${L} run>=${A} back>=${B} peak<=${N}m ago`, at,
            signal: (i, sig) => {
              const w = swing(i, L);
              const unit = sig * close[i]!;
              const now = close[i]!;
              const peakAge = i - w.hiAt, troughAge = i - w.loAt;
              const isTop = peakAge >= 30 && peakAge <= N * 60 && (w.hi - w.minBeforeHi) / unit >= A && (w.hi - now) / unit >= B;
              const isBot = troughAge >= 30 && troughAge <= N * 60 && (w.maxBeforeLo - w.lo) / unit >= A && (now - w.lo) / unit >= B;
              if (isTop && !isBot) return -1;
              if (isBot && !isTop) return 1;
              return 0;
            },
          });
        }
      }
    }
  }
}

interface Score { calls: number; wins: number }
function score(kind: '5m' | '15m') {
  const len = kind === '5m' ? 300 : 900;
  const out = rules.map(() => ({ tune: { calls: 0, wins: 0 } as Score, judge: { calls: 0, wins: 0 } as Score, list: [] as { s: number; d: Dir }[] }));
  let tuneW = 0, judgeW = 0, tuneUp = 0, judgeUp = 0;
  for (let s = Math.ceil((t0 + 3600) / len) * len - t0; s + len < n; s += len) {
    const up = twap60(s + len) >= twap60(s);
    const judge = s >= judgeIdx;
    if (judge) { judgeW++; if (up) judgeUp++; } else { tuneW++; if (up) tuneUp++; }
    const sigs = new Map<number, number>();
    swingMemo.clear();
    rules.forEach((r, ri) => {
      const i = s + r.at;
      let sig = sigs.get(i);
      if (sig === undefined) { sig = sigma1m(i); sigs.set(i, sig); }
      const d = r.signal(i, sig);
      if (d === 0) return;
      const sc = judge ? out[ri]!.judge : out[ri]!.tune;
      out[ri]!.list.push({ s, d });
      sc.calls++;
      if ((d === 1) === up) sc.wins++;
    });
  }
  return { out, tuneW, judgeW, tuneUp, judgeUp };
}

/** Real Polymarket result and cautious entry price (bucket containing call + 10 s, + 1¢) for each window. */
const pm = { cacheDir: join(PATHS.cache, 'polymarket'), retries: 2 };
async function priceWindows(kind: '5m' | '15m', starts: number[]) {
  const len = kind === '5m' ? 300 : 900;
  const got = new Map<number, { outcome: 'UP' | 'DOWN' | 'VOID'; up: PricePoint[]; down: PricePoint[] }>();
  let done = 0;
  await mapLimit(starts, 8, async (s) => {
    const start = s + t0;
    const m = await gammaMarket(`btc-updown-${kind}-${start}`, pm);
    if (++done % 1000 === 0) console.error(`  ${kind} priced ${done}/${starts.length}`);
    if (!m || m.outcome === null) return;
    const [up, down] = await Promise.all([
      priceHistory(m.upTokenId, start - 120, start + len + 60, pm),
      priceHistory(m.downTokenId, start - 120, start + len + 60, pm),
    ]);
    if (up?.length && down?.length) got.set(s, { outcome: m.outcome, up, down });
  });
  return got;
}

interface Priced { calls: number; wins: number; settled: number; pnl: number; entry: number }
const emptyP = (): Priced => ({ calls: 0, wins: 0, settled: 0, pnl: 0, entry: 0 });

const lines: string[] = [];
const tuneDays = dates.filter((d) => d < JUDGE_FROM).length;
const judgeDays = dates.length - tuneDays;
const pct = (s: Score) => (s.calls ? `${((s.wins / s.calls) * 100).toFixed(1)}%` : '–');
for (const kind of ['5m', '15m'] as const) {
  const { out, tuneW, judgeW, tuneUp, judgeUp } = score(kind);
  lines.push(`\n## ${kind}: ${tuneW} tune windows (${tuneDays} days, ${((tuneUp / tuneW) * 100).toFixed(1)}% up), ${judgeW} judged (${judgeDays} days, ${((judgeUp / judgeW) * 100).toFixed(1)}% up)`);
  const rows = rules.map((r, i) => ({ r, ...out[i]! }))
    .filter((x) => x.tune.calls / tuneDays >= 3);
  const best = (minPerDay: number) => rows.filter((x) => x.tune.calls / tuneDays >= minPerDay)
    .sort((a, b) => b.tune.wins / b.tune.calls - a.tune.wins / a.tune.calls).slice(0, 12);
  for (const minPerDay of [3, 10, 30]) {
    lines.push(`\n### best by tune win rate, at least ${minPerDay} calls/day`, '| rule | decide at | tune win | tune/day | JUDGED win | judged/day |', '|---|---|---|---|---|---|');
    for (const x of best(minPerDay)) {
      lines.push(`| ${x.r.name} | ${x.r.at}s | ${pct(x.tune)} | ${(x.tune.calls / tuneDays).toFixed(1)} | **${pct(x.judge)}** | ${(x.judge.calls / judgeDays).toFixed(1)} |`);
    }
  }
  // ---- priced on Polymarket: real result, real entry, $1 per call ----
  const starts = [...new Set(out.flatMap((o) => o.list.map((c) => c.s)))].filter((x) => x >= judgeIdx);
  console.error(`${kind}: pricing ${starts.length} windows`);
  const px = await priceWindows(kind, starts);
  const priced = rules.map((r, ri) => {
    const t = emptyP(), j = emptyP();
    for (const c of out[ri]!.list) {
      if (c.s < judgeIdx) continue;
      const w = px.get(c.s);
      if (!w) continue;
      const raw = bucketPrice(c.d === 1 ? w.up : w.down, c.s + t0 + r.at + 10);
      if (raw === null) continue;
      // +9.4¢: what the bot's 203 real fills cost on average over this price method (measured 2026-12-15).
      const entry = Math.min(0.99, raw + 0.094);
      if (entry > 0.85) continue;
      const b = c.s >= priceCheckIdx ? j : t;
      const cost = entry + takerFee(entry);
      b.calls++; b.entry += entry;
      if (w.outcome === 'VOID') { b.pnl += 0.5 / cost - 1; continue; }
      b.settled++;
      const won = (w.outcome === 'UP') === (c.d === 1);
      if (won) { b.wins++; b.pnl += 1 / cost - 1; } else b.pnl -= 1;
    }
    return { r, t, j };
  });
  const f = (b: Priced) => b.calls ? `${((b.wins / Math.max(1, b.settled)) * 100).toFixed(1)}% · ${Math.round((b.entry / b.calls) * 100)}¢ · ${b.pnl >= 0 ? '+' : ''}${((b.pnl / b.calls) * 100).toFixed(1)}%` : '–';
  for (const minPerDay of [3, 10, 30]) {
    lines.push(`
### ON POLYMARKET (real result, real entry, skip >85¢): best by profit on Dec 7-10, at least ${minPerDay} calls/day, then CHECKED on Dec 11-13`,
      '| rule | decide at | Dec 7-10: win · avg entry · profit per $1 | /day | CHECK Dec 11-13: win · avg entry · profit per $1 | /day |', '|---|---|---|---|---|---|');
    const top = priced.filter((x) => x.t.calls / pickDays >= minPerDay && x.t.calls > 0)
      .sort((a, b) => b.t.pnl / b.t.calls - a.t.pnl / a.t.calls).slice(0, 12);
    for (const x of top) lines.push(`| ${x.r.name} | ${x.r.at}s | ${f(x.t)} | ${(x.t.calls / pickDays).toFixed(1)} | **${f(x.j)}** | ${(x.j.calls / checkDays).toFixed(1)} |`);
  }
  lines.push(`
### ON POLYMARKET: the high-win-rate "follow a sharp 1m move" rules, Dec 7-13 (win · avg entry · profit per $1, calls/day)`, '| rule | 15s | 30s | 60s |', '|---|---|---|---|');
  for (const Z of [1, 1.5, 2, 2.5, 3]) {
    const cell = (at: number) => { const x = priced.find((y) => y.r.name === `follow 1m stretch >=${Z}` && y.r.at === at)!; const b = { calls: x.t.calls + x.j.calls, wins: x.t.wins + x.j.wins, settled: x.t.settled + x.j.settled, pnl: x.t.pnl + x.j.pnl, entry: x.t.entry + x.j.entry }; return `${f(b)} (${(b.calls / 7).toFixed(1)}/day)`; };
    lines.push(`| follow 1m stretch >=${Z} | ${cell(15)} | ${cell(30)} | ${cell(60)} |`);
  }
  lines.push(`
### ON POLYMARKET: follow (bot now) vs fade (call the turn), 3m stretch, decided at 15s, judged days`, '| stretch >= | follow: win · entry · profit | fade: win · entry · profit |', '|---|---|---|');
  for (const Z of [0.5, 1, 1.5, 2]) {
    const fo = priced.find((x) => x.r.name === `follow 3m stretch >=${Z}` && x.r.at === 15)!;
    const fa = priced.find((x) => x.r.name === `fade 3m stretch >=${Z}` && x.r.at === 15)!;
    const sum = (x: typeof fo) => ({ calls: x.t.calls + x.j.calls, wins: x.t.wins + x.j.wins, settled: x.t.settled + x.j.settled, pnl: x.t.pnl + x.j.pnl, entry: x.t.entry + x.j.entry });
    lines.push(`| ${Z} | ${f(sum(fo))} | ${f(sum(fa))} |`);
  }

  // follow vs fade, same stretch, side by side (the core question)
  lines.push(`\n### follow (bot now) vs fade (call the turn), 3m stretch, decide at 15s, judged days`, '| stretch >= | follow win | fade win | calls/day |', '|---|---|---|---|');
  for (const Z of [0.5, 1, 1.5, 2, 2.5, 3]) {
    const f = rows.find((x) => x.r.name === `follow 3m stretch >=${Z}` && x.r.at === 15) ?? null;
    const idx = rules.findIndex((r) => r.name === `follow 3m stretch >=${Z}` && r.at === 15);
    const jf = out[idx]!.judge;
    const jd = out[rules.findIndex((r) => r.name === `fade 3m stretch >=${Z}` && r.at === 15)]!.judge;
    lines.push(`| ${Z} | ${pct(jf)} | ${pct(jd)} | ${(jf.calls / judgeDays).toFixed(1)} |`);
    void f;
  }
}
const report = lines.join('\n');
console.log(report);
writeFileSync(join(PATHS.cache, 'turns.md'), report);
