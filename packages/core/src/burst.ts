import type { Direction } from './evaluate';
import type { Bar } from './types';

/**
 * The 5m "burst" call (chosen 2026-12-15 from apps/backtest/src/turns.ts, real Polymarket results
 * and the bot's measured fill cost, Dec 7-13): 30 s into the window, if Bitcoin moved at least
 * `minZ` normal minutes in the last minute, call that direction. A normal minute = the standard
 * deviation of 1-minute log returns over the previous `sigmaMinutes` minutes.
 * The bot calls every burst of at least `minZ` (1x); each user's burst slider then picks which
 * calls they see and get alerts for, by the call's `burstZ` (see BURST_LEVELS).
 */
export interface BurstRule {
  type: 'burst';
  /** Seconds into the window when the burst is measured (once). */
  atSec: number;
  /** A signal at atSec may still be published up to this many seconds later (ask or feed hiccup). */
  lateSec: number;
  minZ: number;
  sigmaMinutes: number;
  /** Measured win rate of the rule (at minZ); each call shows its own level's (burstWinRate). */
  winRate: number;
  version: string;
  /**
   * Early exit (SELL): at each of `exitMarksSec` (seconds into the window), if Bitcoin's last minute
   * moved at least `exitZ` normal minutes AGAINST the call, with the normal minute frozen at the
   * call, sell the called side. Null: hold to the close. Chosen 2026-12-15 from
   * apps/backtest/src/switchExits.ts (109 burst calls Dec 7-13, real Polymarket prices): exitZ 2
   * made +21.0% per $1 against +19.7% holding (16 early exits); every gentler switch made less.
   */
  exitZ: number | null;
  exitMarksSec: readonly number[];
  /**
   * The worth-it price check (win rate - ask - fee >= the market's minEdge). False: only the
   * config.maxAsk cap applies, and a call's maxPrice is that cap. Off for 5m since 2026-12-15
   * (burstFloor.ts, Dec 7-13 at live-like asks): the bursts it skipped, ~20 a day, about broke even
   * (-1% per $1), so with it off the day makes about the same in total, over ~90 calls not ~70.
   * Absent: on.
   */
  edgeCheck?: boolean;
}

export interface Burst {
  direction: Direction;
  /** Last minute's move in normal 1-minute moves (signed). */
  z: number;
  /** The normal minute (std of 1-minute log returns) when the burst was measured, kept for the exit. */
  sigma?: number;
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
  return burstMeasure(bars1s, sigmaMinutes, at)?.z ?? null;
}

/** burstZ with the normal minute it divided by. */
export function burstMeasure(bars1s: readonly Bar[], sigmaMinutes: number, at?: number): { z: number; sigma: number } | null {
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
  return { z: Math.log(now / prev) / sigma, sigma };
}

/**
 * The early-exit check at second `at`: true when the last minute moved at least `exitZ` normal
 * minutes (the call's frozen `sigma`) against the call. Null when it cannot be measured.
 */
export function burstExit(bars1s: readonly Bar[], burst: Burst, exitZ: number, at: number): boolean | null {
  if (!burst.sigma) return null;
  const now = closeAt(bars1s, at), prev = closeAt(bars1s, at - 60);
  if (now === null || prev === null || now <= 0 || prev <= 0) return null;
  const z = Math.log(now / prev) / burst.sigma;
  return (burst.direction === 'UP' ? z : -z) <= -exitZ;
}

/** The burst signal, or null when the move is under `minZ` (or history is short). */
export function burstSignal(bars1s: readonly Bar[], rule: Pick<BurstRule, 'minZ' | 'sigmaMinutes'>, at?: number): Burst | null {
  const m = burstMeasure(bars1s, rule.sigmaMinutes, at);
  if (m === null || Math.abs(m.z) < rule.minZ) return null;
  return { direction: m.z > 0 ? 'UP' : 'DOWN', z: m.z, sigma: m.sigma };
}

/** One step of the burst slider: what calls at least this big did on past windows. */
export interface BurstLevel {
  /** Burst at least this many normal minutes. */
  z: number;
  /** Share of settled calls that won. */
  winRate: number;
  callsPerDay: number;
  /** Profit per $1 staked, held to the close, after the bot's real fill cost and the fee. */
  profit: number;
}

/**
 * Burst calls at 0:30 on Polymarket's own results, Dec 7-13 2026 (7 days), entry = price history
 * + 9.4c (the bot's measured fill cost), skipped above 85c, held to the close.
 * Source: apps/backtest/src/burstFloor.ts (data/cache/burst-floor.md).
 */
export const BURST_LEVELS: readonly BurstLevel[] = [
  { z: 1, winRate: 0.741, callsPerDay: 89.9, profit: 0.1 },
  { z: 1.25, winRate: 0.748, callsPerDay: 62.3, profit: 0.098 },
  { z: 1.5, winRate: 0.789, callsPerDay: 40.6, profit: 0.155 },
  { z: 1.75, winRate: 0.799, callsPerDay: 25.6, profit: 0.165 },
  { z: 2, winRate: 0.826, callsPerDay: 15.6, profit: 0.197 },
  { z: 2.25, winRate: 0.868, callsPerDay: 9.7, profit: 0.274 },
  { z: 2.5, winRate: 0.918, callsPerDay: 7, profit: 0.357 },
];

/** The slider's level for a minimum burst: the highest step at or below it (the lowest step below 1x). */
export function burstLevel(minZ: number): BurstLevel {
  let out = BURST_LEVELS[0]!;
  for (const l of BURST_LEVELS) if (l.z <= minZ + 1e-9) out = l;
  return out;
}

/** A call's win chance from its burst size: the win rate of calls at least that big. */
export function burstWinRate(absZ: number): number {
  return burstLevel(absZ).winRate;
}
