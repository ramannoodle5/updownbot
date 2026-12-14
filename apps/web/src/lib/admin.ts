/** Pure helpers for the admin page (live calibration, hold vs scalp). */

const r2 = (x: number) => Math.round(x * 100) / 100;
const r4 = (x: number) => Math.round(x * 10000) / 10000;

export interface CalibrationRow {
  from: number;
  to: number;
  n: number;
  avgP: number;
  /** Fraction of these calls that won. */
  actual: number;
}

/** Deciles of the predicted win chance vs what really happened (settled WIN/LOSS only). */
export function calibration(rows: readonly { p: number; outcome: string | null }[]): CalibrationRow[] {
  const buckets = new Map<number, { n: number; sumP: number; wins: number }>();
  for (const r of rows) {
    if (r.outcome !== 'WIN' && r.outcome !== 'LOSS') continue;
    const d = Math.min(9, Math.floor(r.p * 10 + 1e-9));
    const b = buckets.get(d) ?? { n: 0, sumP: 0, wins: 0 };
    b.n += 1;
    b.sumP += r.p;
    if (r.outcome === 'WIN') b.wins += 1;
    buckets.set(d, b);
  }
  return [...buckets.entries()]
    .sort(([a], [b]) => a - b)
    .map(([d, b]) => ({ from: d / 10, to: (d + 1) / 10, n: b.n, avgP: r4(b.sumP / b.n), actual: r4(b.wins / b.n) }));
}

export interface HoldVsScalpRow {
  grade: string;
  kind: string;
  /** Settled calls (WIN/LOSS) in this group. */
  n: number;
  /** Hold-to-settle P&L, $100 stakes. */
  holdPnl: number;
  rules: Record<string, { n: number; pnl: number }>;
}

const GRADE_ORDER = ['A+', 'A', 'B'];

/** Hold P&L vs each shadow-scalp rule's P&L, per grade × market (spec §5.8; admin only). */
export function holdVsScalp(
  calls: readonly { id: string; grade: string; kind: string; outcome: string | null; pnlUsd: number | null }[],
  scalps: readonly { calloutId: string; ruleId: string; pnlUsd: number }[],
): HoldVsScalpRow[] {
  const byCall = new Map<string, { ruleId: string; pnlUsd: number }[]>();
  for (const s of scalps) byCall.set(s.calloutId, [...(byCall.get(s.calloutId) ?? []), s]);
  const groups = new Map<string, HoldVsScalpRow>();
  for (const c of calls) {
    if (c.outcome !== 'WIN' && c.outcome !== 'LOSS') continue;
    const key = `${c.grade}|${c.kind}`;
    const g = groups.get(key) ?? { grade: c.grade, kind: c.kind, n: 0, holdPnl: 0, rules: {} };
    g.n += 1;
    g.holdPnl = r2(g.holdPnl + (c.pnlUsd ?? 0));
    for (const s of byCall.get(c.id) ?? []) {
      const rule = (g.rules[s.ruleId] ??= { n: 0, pnl: 0 });
      rule.n += 1;
      rule.pnl = r2(rule.pnl + s.pnlUsd);
    }
    groups.set(key, g);
  }
  return [...groups.values()].sort(
    (a, b) => GRADE_ORDER.indexOf(a.grade) - GRADE_ORDER.indexOf(b.grade) || a.kind.localeCompare(b.kind, 'en', { numeric: true }),
  );
}
