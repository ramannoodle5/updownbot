import type { Direction, MarketKind, MarketWindow } from '@dexup/core';
import type { ResultSummary } from '../../../engine/src/bus.ts';
import type { CallState, LivePlan, LiveStatus, ScanMessage } from './live';

const floorCents = (price: number) => Math.floor(price * 100 + 1e-9);

/** Rounds down, so "worth it up to" never overstates the limit (float error tolerated: 0.57 → 57¢). */
export function centsFloor(price: number): string {
  return `${floorCents(price)}¢`;
}

/** ✓ when the ask, as shown (rounded cents), is at most the limit, as shown (floored cents). */
export function priceOk(ask: number, maxPrice: number): boolean {
  return Math.round(ask * 100) <= floorCents(maxPrice);
}

/** A scan older than this no longer counts as "Polymarket now". */
export const SCAN_STALE_MS = 5000;

/** The live best ask for the called side from this market's latest scan (Pro only); null if none or stale. */
export function askFor(scan: ScanMessage | null, direction: Direction, nowMs: number): number | null {
  if (!scan || scan.receivedMs === undefined || nowMs - scan.receivedMs > SCAN_STALE_MS) return null;
  const ask = direction === 'UP' ? scan.askUp : scan.askDown;
  return typeof ask === 'number' && Number.isFinite(ask) ? ask : null;
}

export type PanelMode = 'connecting' | 'call' | 'ended' | 'paper' | 'scanning';

/**
 * What the right-hand panel shows. Nothing is decided before the gateway states the plan.
 * DexUp is paid only: a socket without Pro (plan 'none') only ever sees the "ended" panel.
 */
export function panelMode(o: { plan: LivePlan | null; isAdmin: boolean; hasCall: boolean; paper: boolean }): PanelMode {
  if (o.plan === null) return 'connecting';
  if (o.plan === 'none') return 'ended';
  if (o.isAdmin) return o.hasCall ? 'call' : 'scanning';
  if (o.plan !== 'pro') return 'ended';
  if (o.hasCall) return 'call';
  return o.paper ? 'paper' : 'scanning';
}

/** The header's status dot: neutral until feed health is known. */
export function liveDot(status: LiveStatus, healthy: boolean | null): { label: string; tone: 'neutral' | 'live' | 'bad' } {
  if (status === 'refused') return { label: 'subscription required', tone: 'bad' };
  if (status === 'reconnecting') return { label: 'Reconnecting…', tone: 'bad' };
  if (status === 'connecting' || healthy === null) return { label: 'Connecting…', tone: 'neutral' };
  return healthy ? { label: 'live', tone: 'live' } : { label: 'data paused', tone: 'bad' };
}

/** A settled call, as counted in today's stats. */
export interface TodayRow {
  id: string;
  grade: string;
  outcome: 'WIN' | 'LOSS' | 'VOID' | null;
  publishedSec: number;
  public: boolean;
}

export type TodayStats = Record<'A+' | 'A' | 'B', { wins: number; settled: number }>;

/** Server rows plus results that arrived live, once per call (a live outcome wins). */
export function mergeTodayRows(server: readonly TodayRow[], live: readonly ResultSummary[]): TodayRow[] {
  const byId = new Map<string, TodayRow>(server.map((r) => [r.id, r]));
  for (const r of live) byId.set(r.id, { id: r.id, grade: r.grade, outcome: r.outcome, publishedSec: r.publishedSec, public: r.public });
  return [...byId.values()];
}

/** Today's (UTC) public calls: wins / settled per grade, VOID and pending excluded. */
export function todayStats(rows: readonly TodayRow[], nowSec: number): TodayStats {
  const dayStart = nowSec - (((nowSec % 86_400) + 86_400) % 86_400);
  const s: TodayStats = { 'A+': { wins: 0, settled: 0 }, A: { wins: 0, settled: 0 }, B: { wins: 0, settled: 0 } };
  for (const r of rows) {
    if (!r.public || r.publishedSec < dayStart || r.publishedSec > nowSec) continue;
    if (r.outcome !== 'WIN' && r.outcome !== 'LOSS') continue;
    const g = s[r.grade as keyof TodayStats];
    if (!g) continue;
    g.settled += 1;
    if (r.outcome === 'WIN') g.wins += 1;
  }
  return s;
}

/** "A+ 9/11 · A 14/20 · B 6/10". */
export function formatTodayStats(s: TodayStats): string {
  return (['A+', 'A', 'B'] as const).map((g) => `${g} ${s[g].wins}/${s[g].settled}`).join(' · ');
}

/** A settled result stays in the panel this long after it arrives, then the next window takes over. */
export const SETTLED_SHOW_MS = 10_000;
/** A closed window's call waits in the panel for its result at most this long. */
export const SETTLING_MAX_SEC = 600;

/**
 * The one call the panel is about, if any:
 * - `active`: this market's call for its current window (open). Nothing else may show while it is.
 * - `settling`: the latest call's window has closed and its result has not arrived yet.
 * - `settled`: its result arrived live less than SETTLED_SHOW_MS ago.
 * Otherwise null: there is no call to show and the panel says so.
 * `nowMs` 0 means no clock yet (first render): only the current window's call counts.
 */
export type CallSlot = { state: 'active' | 'settling' | 'settled'; call: CallState };

export function callSlot(calls: readonly CallState[], kind: MarketKind, window: MarketWindow | null, nowMs: number): CallSlot | null {
  let latest: CallState | null = null;
  for (const c of calls) {
    if (c.call.window.kind === kind && (!latest || c.call.window.end > latest.call.window.end)) latest = c;
  }
  if (!latest) return null;
  const w = latest.call.window;
  const nowSec = nowMs / 1000;
  if (window?.slug === w.slug && (nowMs === 0 || nowSec < w.end)) return { state: 'active', call: latest };
  if (nowMs === 0) return null;
  if (latest.outcome === null) return nowSec - w.end < SETTLING_MAX_SEC ? { state: 'settling', call: latest } : null;
  const at = latest.outcomeMs;
  return at !== undefined && nowMs - at >= 0 && nowMs - at < SETTLED_SHOW_MS ? { state: 'settled', call: latest } : null;
}
