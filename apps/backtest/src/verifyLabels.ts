import type { Bar, MarketKind } from '@dexup/core';
import { windowLabels } from './dataset';
import { type PmDeps, gammaMarket, mapLimit } from './polymarket';

export interface VerifyResult {
  kind: MarketKind;
  windows: number;
  /** Windows with an UP/DOWN Polymarket outcome. */
  compared: number;
  agree: number;
  voids: number;
  /** Not listed on Gamma or not resolved. */
  missing: number;
  pct: number;
  mismatches: { slug: string; ours: 'UP' | 'DOWN'; polymarket: 'UP' | 'DOWN' }[];
}

/**
 * Compares our labels (exchange twap60(end) ≥ twap60(start)) with the real Polymarket outcomes
 * (Chainlink TWAP) from Gamma for windows starting in [fromSec, toSec).
 */
export async function verifyLabels(
  kind: MarketKind,
  days: Iterable<Bar[]>,
  opts: PmDeps & { fromSec?: number; toSec?: number; concurrency?: number } = {},
): Promise<VerifyResult> {
  const labels = windowLabels(days, kind).filter(
    (l) => l.start >= (opts.fromSec ?? -Infinity) && l.start < (opts.toSec ?? Infinity),
  );
  const outcomes = await mapLimit(labels, opts.concurrency ?? 6, (l) => gammaMarket(l.slug, opts));
  const r: VerifyResult = { kind, windows: labels.length, compared: 0, agree: 0, voids: 0, missing: 0, pct: NaN, mismatches: [] };
  labels.forEach((l, i) => {
    const o = outcomes[i]?.outcome ?? null;
    if (o === null) r.missing++;
    else if (o === 'VOID') r.voids++;
    else {
      r.compared++;
      const ours = l.label ? 'UP' : 'DOWN';
      if (ours === o) r.agree++;
      else r.mismatches.push({ slug: l.slug, ours, polymarket: o });
    }
  });
  r.pct = r.compared ? (100 * r.agree) / r.compared : NaN;
  return r;
}

export function formatVerify(r: VerifyResult): string {
  return [
    `verifyLabels ${r.kind}: ${r.windows} windows, ${r.compared} compared, ${r.agree} agree → ${r.pct.toFixed(1)}% agreement`,
    `  VOID ${r.voids}, missing/unresolved ${r.missing}`,
    ...r.mismatches.map((m) => `  mismatch ${m.slug}: ours ${m.ours}, polymarket ${m.polymarket}`),
  ].join('\n');
}
