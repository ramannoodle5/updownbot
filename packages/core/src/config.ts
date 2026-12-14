import type { FeeModel, ScalpRule } from './types';

export interface GradeRule {
  minP: number;
  minAgree: number;
}

const config = {
  minEdge: 0.04,
  /** Never publish when the called side's ask is above this; maxPrice is capped at it too. */
  maxAsk: 0.85,
  /** predictUp output is clamped into [lo, hi] (calibrated or not). */
  pClamp: { lo: 0.02, hi: 0.98 },
  earliestSec: 5,
  cutoffSec: { '5m': 60, '15m': 180 } as const,
  warnBelowP: 0.45,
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
  gradesByKind: {} as Partial<Record<'5m' | '15m', Record<'A+' | 'A' | 'B', GradeRule>>>,
  minEdgeByKind: {} as Partial<Record<'5m' | '15m', number>>,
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
