import type { BurstRule } from './burst';
import type { FeeModel, ScalpRule } from './types';

export interface GradeRule {
  minP: number;
  minAgree: number;
}

/** The 15m call: the model, only when very sure and early (chosen 2026-12-15, apps/backtest/src/frontier.ts). */
export interface ModelCallRule {
  type: 'model';
  minP: number;
  /** Share of indicators agreeing (agree / total). */
  minAgree: number;
  /** Latest second into the window a call may be made. */
  latestSec: number;
}

/** 'grades': the model graded A+/A/B by the grade tables (the backtest and engine tests use it). */
export type CallRule = BurstRule | ModelCallRule | 'grades';

const config = {
  minEdge: 0.04,
  /** Never publish when the called side's ask is above this; maxPrice is capped at it too. */
  maxAsk: 0.85,
  /** predictUp output is clamped into [lo, hi] (calibrated or not). */
  pClamp: { lo: 0.02, hi: 0.98 },
  earliestSec: 5,
  cutoffSec: { '5m': 60, '15m': 180 } as const,
  /** Minimum spacing between HIDDEN admin-log events per window. */
  hiddenEverySec: 30,
  lockInBid: 0.9,
  entryDelaySec: 10,
  entryStakeUsd: 100,
  staleFeedMs: 3000,
  grades: {
    'A+': { minP: 0.7, minAgree: 0.7 },
    A: { minP: 0.64, minAgree: 0.62 },
    B: { minP: 0.58, minAgree: 0.55 },
  } as Record<'A+' | 'A' | 'B', GradeRule>,
  /**
   * Per-market overrides (5m and 15m are different markets): grade cutoffs and the worth-it edge.
   * A market without an entry uses `grades` / `minEdge`. Read them through gradeRules(kind) and
   * minEdgeFor(kind), never directly.
   */
  //
  // Tuned out of sample 2026-12-14 (apps/backtest/reports/tune-2026-12-14.md):
  //   npm run -w @dexup/backtest tune -- --calib-from 2026-12-03 --valid-from 2026-12-07 --test-from 2026-12-10 --to 2026-12-13
  // Tuning model trained 2026-11-13..12-02, calibrated 12-03..12-06; cutoffs chosen on 12-07..12-09
  // (best smoothed pessimistic edge-sim ROI, >= 30 calls/week, B-or-better win >= 60%, every grade's
  // win rate inside its band); 12-10..12-13 only reported. Test days, shared -> tuned:
  //   5m  1138 -> 1075 calls, win 66.6% -> 70.2%, ROI pess 13.7% -> 17.8%
  //   15m  384 ->  382 calls, win 61.2% -> 69.4%, ROI pess  9.9% -> 15.4%
  // minAgree k/31 is written as floor(k/31*1000)/1000 (0.709 = 22, 0.612 = 19, 0.387 = 12 of 31).
  // Retune with the same command on recent days (docs/OPERATIONS.md section 5.1).
  gradesByKind: {
    '5m': {
      'A+': { minP: 0.7, minAgree: 0.709 },
      A: { minP: 0.62, minAgree: 0.709 },
      B: { minP: 0.59, minAgree: 0.709 },
    },
    '15m': {
      'A+': { minP: 0.72, minAgree: 0.709 },
      A: { minP: 0.68, minAgree: 0.612 },
      B: { minP: 0.67, minAgree: 0.387 },
    },
  } as Partial<Record<'5m' | '15m', Record<'A+' | 'A' | 'B', GradeRule>>>,
  minEdgeByKind: { '5m': 0.03, '15m': 0.04 } as Partial<Record<'5m' | '15m', number>>,
  /**
   * What makes a call, per market. Only these calls are published, all graded A+ (the grade tables
   * above still grade the model's live read for scans and the admin log). Chosen 2026-12-15 on
   * Polymarket's real results with the bot's measured fill cost (+9.4¢ over the price history):
   *   5m  burst >= 1 normal minute at 0:30 (each user's slider filters by size, BURST_LEVELS):
   *       1x 74% win ~90/day +10% per $1 ... 2.5x 92% win ~7/day +36% (burstFloor.ts); only the
   *       85c cap, no edge check (BurstRule.edgeCheck)
   *   15m model p >= 0.78, agree >= 65%, by 1:00: 76% win, ~10/day, entry ~70¢, +8% per $1 (frontier.ts)
   */
  callRules: {
    '5m': {
      type: 'burst', atSec: 30, lateSec: 10, minZ: 1, sigmaMinutes: 30, winRate: 0.741, version: 'burst-z1',
      exitZ: 2, exitMarksSec: [60, 120, 180, 240], edgeCheck: false,
    },
    '15m': { type: 'model', minP: 0.78, minAgree: 0.65, latestSec: 60 },
  } as Record<'5m' | '15m', CallRule>,
  /** Below this win probability a call is graded D (logged, never shown). */
  dCutoffP: 0.52,
  /** Minimum |vote| for an indicator to count as agreeing. */
  minVoteAbs: 0.1,
  bigTradeUsd: 250000,
  /** Only implemented venue; setting exists so Polymarket US can be added (§6.4). */
  venue: 'polymarket-intl' as 'polymarket-intl',
  scalpRules: [
    { id: '5m-a', kind: '5m', tp: 0.15, sl: 0.12, maxHoldSec: 90 },
    { id: '5m-b', kind: '5m', tp: 0.25, sl: 0.15, maxHoldSec: 180 },
    { id: '15m-a', kind: '15m', tp: 0.15, sl: 0.12, maxHoldSec: 300 },
    { id: '15m-b', kind: '15m', tp: 0.25, sl: 0.15, maxHoldSec: 600 },
  ] as ScalpRule[],
  feeModel: { kind: 'polymarket-crypto', takerRate: 0.05 } as FeeModel,
};

export type Config = typeof config;
export default config;
