import { config } from '@dexup/core';
import { SHOWN_GRADES, type ShownGrade } from './stats';

/** z for a two-sided 90% interval. */
const Z90 = 1.6448536269514722;
/** Each shown grade needs at least this many settled live calls before launch (spec §7). */
export const GATE_MIN_CALLS = 100;

/** Wilson score interval for k wins out of n (90% by default). */
export function wilson(k: number, n: number, z = Z90): [number, number] {
  if (n <= 0) return [0, 1];
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

/** Win-rate band each grade must land in: A+ [0.70, 1], A [0.64, 0.70], B [0.58, 0.64] (from config). */
export function gradeBands(): Record<ShownGrade, [number, number]> {
  const g = config.grades;
  return { 'A+': [g['A+'].minP, 1], A: [g.A.minP, g['A+'].minP], B: [g.B.minP, g.A.minP] };
}

export interface GateRow {
  grade: string;
  outcome: 'WIN' | 'LOSS' | 'VOID' | null;
  pnlUsd: number | null;
}

export interface GateGrade {
  n: number;
  /** Fraction 0..1. */
  winRate: number;
  wilsonLow: number;
  wilsonHigh: number;
  bandLow: number;
  bandHigh: number;
  /** Over calls with a 10 s fill only. */
  roiPct: number;
  /** Settled calls without a 10 s fill (pnl null): counted in n and win rate, excluded from ROI. */
  missingFill: number;
  pass: boolean;
}

/**
 * Launch gate (spec §7) over ALL settled calls, paper mode included (VOID and pending skipped).
 * Pass = n ≥ 100 AND the 90% Wilson interval overlaps the grade's band AND ROI > 0
 * (ROI over calls with a 10 s fill only; win rate over every WIN/LOSS).
 */
export function gateStatus(rows: readonly GateRow[]): Record<ShownGrade, GateGrade> {
  const bands = gradeBands();
  const out = {} as Record<ShownGrade, GateGrade>;
  for (const grade of SHOWN_GRADES) {
    let n = 0;
    let wins = 0;
    let pnl = 0;
    let pnlN = 0;
    for (const r of rows) {
      if (r.grade !== grade || (r.outcome !== 'WIN' && r.outcome !== 'LOSS')) continue;
      n += 1;
      if (r.outcome === 'WIN') wins += 1;
      if (r.pnlUsd !== null && Number.isFinite(r.pnlUsd)) {
        pnl += r.pnlUsd;
        pnlN += 1;
      }
    }
    const [wilsonLow, wilsonHigh] = wilson(wins, n);
    const [bandLow, bandHigh] = bands[grade];
    const roiPct = pnlN ? (pnl / (pnlN * config.entryStakeUsd)) * 100 : 0;
    const overlaps = wilsonLow <= bandHigh && wilsonHigh >= bandLow;
    out[grade] = {
      n,
      winRate: n ? wins / n : 0,
      wilsonLow,
      wilsonHigh,
      bandLow,
      bandHigh,
      roiPct,
      missingFill: n - pnlN,
      pass: n >= GATE_MIN_CALLS && overlaps && roiPct > 0,
    };
  }
  return out;
}
