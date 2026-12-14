import type { FeatureContext } from './indicators/context';
import { atr } from './ta';

/**
 * Minimum context before a call may be published (a cold start published p = 0.98 minutes after
 * launch: the features were nothing like training). Until then the engine only scans, flagged warming.
 */
export const WARMUP_GATE = { min1s: 900, minTraded1s: 600, min1m: 60 } as const;

export interface WarmupProgress {
  /**
   * min(traded 1s bars of the newest 900, 1s bars − 300), clamped to [0, need1s]: it reaches need1s
   * (600) exactly when both 1s conditions hold (≥ 900 bars, ≥ 600 of them traded).
   */
  bars1s: number;
  need1s: number;
  /** 1m bars with a taker split, clamped to need1m. */
  bars1m: number;
  need1m: number;
}

export interface WarmupStatus {
  ready: boolean;
  /** What is still short, e.g. "1s bars 300/900" (empty when ready). */
  missing: string[];
  /** Progress for the warm-up meter (the scan's `warmup` field). */
  progress: WarmupProgress;
}

/**
 * Ready when the context has ≥ 900 1s bars, ≥ 600 of the newest 900 with real trades (not
 * flat-filled), ≥ 60 futures-consistent 1m bars (with a taker split: Coinbase-filled minutes have
 * none) and a computable 1m ATR(14).
 */
export function warmupStatus(ctx: FeatureContext): WarmupStatus {
  const g = WARMUP_GATE;
  const missing: string[] = [];
  const n1s = ctx.bars1s.length;
  if (n1s < g.min1s) missing.push(`1s bars ${n1s}/${g.min1s}`);
  const traded = ctx.bars1s.slice(-g.min1s).filter((b) => b.trades > 0).length;
  if (traded < g.minTraded1s) missing.push(`traded 1s bars ${traded}/${g.minTraded1s}`);
  const n1m = ctx.bars1m.filter((b) => b.buyVol + b.sellVol > 0).length;
  if (n1m < g.min1m) missing.push(`1m bars ${n1m}/${g.min1m}`);
  const a = atr(ctx.bars1m, 14).at(-1);
  if (a === undefined || !Number.isFinite(a) || a <= 0) missing.push('ATR');
  const need1s = g.minTraded1s;
  const progress: WarmupProgress = {
    bars1s: Math.max(0, Math.min(need1s, traded, n1s - (g.min1s - g.minTraded1s))),
    need1s,
    bars1m: Math.min(g.min1m, n1m),
    need1m: g.min1m,
  };
  return { ready: missing.length === 0, missing, progress };
}
