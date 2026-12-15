import type { Direction } from './evaluate';
import type { Bar } from './types';

/**
 * The 5m "burst" call (chosen 2026-12-15 from apps/backtest/src/turns.ts, real Polymarket results
 * and the bot's measured fill cost, Dec 7-13): 30 s into the window, if Bitcoin moved at least
 * `minZ` normal minutes in the last minute, call that direction. A normal minute = the standard
 * deviation of 1-minute log returns over the previous `sigmaMinutes` minutes.
 * minZ 2 measured: 83% win, ~15 calls/day, average entry 69¢, +20% per $1.
 */
export interface BurstRule {
  type: 'burst';
  /** Seconds into the window when the burst is measured (once). */
  atSec: number;
  /** A signal at atSec may still be published up to this many seconds later (ask or feed hiccup). */
  lateSec: number;
  minZ: number;
  sigmaMinutes: number;
  /** Measured win rate of the rule, shown as the call's win chance. */
  winRate: number;
  version: string;
}

export interface Burst {
  direction: Direction;
  /** Last minute's move in normal 1-minute moves (signed). */
  z: number;
}

/** Close of the last bar at or before `t` (bars sorted by t), or null if none. */
function closeAt(bars: readonly Bar[], t: number): number | null {
  let lo = 0, hi = bars.length - 1, out = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid]!.t <= t) { out = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return out < 0 ? null : bars[out]!.c;
}

/**
 * The last minute's move in normal 1-minute moves at second `at` (default: the newest bar), exactly
 * as the backtest does (apps/backtest/src/turns.ts sigma1m): ln(c(t)/c(t-60)) / std of
 * ln(c(k)/c(k-60)) for k = t-sigma+60 … t step 60, c(x) = close of the last bar at or before x.
 * Null without enough history (the oldest bar must be at or before t - sigma - 60).
 */
export function burstZ(bars1s: readonly Bar[], sigmaMinutes: number, at?: number): number | null {
  const newest = bars1s.at(-1);
  if (!newest) return null;
  const t = at ?? newest.t;
  if (bars1s[0]!.t > t - sigmaMinutes * 60 - 60) return null;
  let s = 0, s2 = 0, m = 0;
  for (let k = t - sigmaMinutes * 60 + 60; k <= t; k += 60) {
    const a = closeAt(bars1s, k), b = closeAt(bars1s, k - 60);
    if (a === null || b === null || a <= 0 || b <= 0) return null;
    const r = Math.log(a / b);
    s += r; s2 += r * r; m++;
  }
  const sigma = Math.sqrt(Math.max(s2 / m - (s / m) ** 2, 1e-12));
  const now = closeAt(bars1s, t), prev = closeAt(bars1s, t - 60);
  if (now === null || prev === null || now <= 0 || prev <= 0) return null;
  return Math.log(now / prev) / sigma;
}

/** The burst signal, or null when the move is under `minZ` (or history is short). */
export function burstSignal(bars1s: readonly Bar[], rule: Pick<BurstRule, 'minZ' | 'sigmaMinutes'>, at?: number): Burst | null {
  const z = burstZ(bars1s, rule.sigmaMinutes, at);
  if (z === null || Math.abs(z) < rule.minZ) return null;
  return { direction: z > 0 ? 'UP' : 'DOWN', z };
}
