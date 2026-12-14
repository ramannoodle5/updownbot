import { config } from '@dexup/core';

/** Pure helpers for the admin page (engine status, live calibration, hold vs scalp). */

/** The engine writes feed_health and engine_heartbeat every 5 s. */
export const ENGINE_WRITE_CADENCE_MS = 5_000;
/** No heartbeat for this long → "Engine offline". */
export const ENGINE_OFFLINE_MS = 15_000;

/** Above this share of late trades the engine logs "dropping late trades" (engine runner MAX_LATE_RATIO). */
export const LATE_RATIO_WARN = 0.2;

export interface Heartbeat {
  at: number;
  healthy: boolean;
  /** null when the engine did not report it. */
  publicMode: boolean | null;
  /** Exchange clock minus the engine's clock, ms (null or absent when not reported). */
  clockOffsetMs?: number | null;
  /** Share of recent trades that arrived too late to count, 0..1 (null or absent when not reported). */
  lateRatio?: number | null;
}

const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);

/** engine_state.engine_heartbeat = { at: epochMs, healthy, publicMode, clockOffsetMs, lateRatio }. */
export function parseHeartbeat(v: unknown): Heartbeat | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.at !== 'number' || !Number.isFinite(o.at) || typeof o.healthy !== 'boolean') return null;
  return {
    at: o.at,
    healthy: o.healthy,
    publicMode: typeof o.publicMode === 'boolean' ? o.publicMode : null,
    clockOffsetMs: num(o.clockOffsetMs),
    lateRatio: num(o.lateRatio),
  };
}

export interface EngineStatus {
  venues: { venue: string; lastMs: number | null; ageMs: number | null; stale: boolean }[];
  online: boolean;
  /** The engine's own health flag; null when there is no heartbeat. */
  healthy: boolean | null;
  heartbeatAt: number | null;
  publicMode: boolean;
  publicModeSource: 'engine' | 'web env';
  clockOffsetMs: number | null;
  lateRatio: number | null;
  /** The engine is dropping many late trades (lateRatio above LATE_RATIO_WARN): check the clock. */
  lateTrouble: boolean;
}

/**
 * A venue is stale when now − last > staleFeedMs + the 5 s write cadence.
 * PUBLIC_MODE comes from the engine's heartbeat, falling back to the web's own env (labelled as such).
 */
export function engineStatus(
  feeds: Record<string, number | null>,
  heartbeat: Heartbeat | null,
  now: number,
  envPublicMode: boolean,
): EngineStatus {
  const limit = config.staleFeedMs + ENGINE_WRITE_CADENCE_MS;
  const venues = Object.entries(feeds).map(([venue, lastMs]) => {
    const ageMs = lastMs === null ? null : now - lastMs;
    return { venue, lastMs, ageMs, stale: ageMs === null || ageMs > limit };
  });
  const fromEngine = heartbeat?.publicMode ?? null;
  return {
    venues,
    online: !!heartbeat && now - heartbeat.at <= ENGINE_OFFLINE_MS,
    healthy: heartbeat?.healthy ?? null,
    heartbeatAt: heartbeat?.at ?? null,
    publicMode: fromEngine ?? envPublicMode,
    publicModeSource: fromEngine === null ? 'web env' : 'engine',
    clockOffsetMs: heartbeat?.clockOffsetMs ?? null,
    lateRatio: heartbeat?.lateRatio ?? null,
    lateTrouble: (heartbeat?.lateRatio ?? 0) > LATE_RATIO_WARN,
  };
}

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
  /** Settled calls left out because they had no 10 s fill (pnl null). */
  missingFill: number;
  rules: Record<string, { n: number; pnl: number }>;
}

const GRADE_ORDER = ['A+', 'A', 'B'];

/** Hold P&L vs each shadow-scalp rule's P&L, per grade × market (spec §5.8; admin only). Calls without a fill are skipped. */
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
    const g = groups.get(key) ?? { grade: c.grade, kind: c.kind, n: 0, holdPnl: 0, missingFill: 0, rules: {} };
    groups.set(key, g);
    if (c.pnlUsd === null) {
      g.missingFill += 1;
      continue;
    }
    g.n += 1;
    g.holdPnl = r2(g.holdPnl + c.pnlUsd);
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
