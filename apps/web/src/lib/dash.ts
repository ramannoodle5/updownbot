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
  /** 5m burst calls: the burst's size (the burst slider filters on it); absent/null otherwise. */
  burstZ?: number | null;
}

/** Only A+ calls are made and shown; older A/B rows are ignored. */
export type TodayStats = Record<'A+', { wins: number; settled: number }>;

/** Server rows plus results that arrived live, once per call (a live outcome wins). */
export function mergeTodayRows(server: readonly TodayRow[], live: readonly ResultSummary[]): TodayRow[] {
  const byId = new Map<string, TodayRow>(server.map((r) => [r.id, r]));
  for (const r of live) byId.set(r.id, { id: r.id, grade: r.grade, outcome: r.outcome, publishedSec: r.publishedSec, public: r.public, burstZ: r.burstZ ?? null });
  return [...byId.values()];
}

/**
 * Today's (UTC) calls: wins / settled per grade, VOID and pending excluded. Public calls by
 * default; with `practice` (admins in paper mode), the paper calls (public = false) instead.
 */
export function todayStats(rows: readonly TodayRow[], nowSec: number, practice = false): TodayStats {
  const dayStart = nowSec - (((nowSec % 86_400) + 86_400) % 86_400);
  const s: TodayStats = { 'A+': { wins: 0, settled: 0 } };
  for (const r of rows) {
    if (r.public === practice || r.publishedSec < dayStart || r.publishedSec > nowSec) continue;
    if (r.outcome !== 'WIN' && r.outcome !== 'LOSS') continue;
    const g = s[r.grade as keyof TodayStats];
    if (!g) continue;
    g.settled += 1;
    if (r.outcome === 'WIN') g.wins += 1;
  }
  return s;
}

/** "A+ 9/11". */
export function formatTodayStats(s: TodayStats): string {
  return `A+ ${s['A+'].wins}/${s['A+'].settled}`;
}

/**
 * The one call the panel is about: this market's call for its current window, while that window is
 * open. Once the window closes the panel goes straight back to the live lean for the new window (the
 * result shows in Recent when it arrives). `nowMs` 0 means no clock yet (first render).
 */
export type CallSlot = { state: 'active'; call: CallState };

export function callSlot(calls: readonly CallState[], kind: MarketKind, window: MarketWindow | null, nowMs: number): CallSlot | null {
  let latest: CallState | null = null;
  for (const c of calls) {
    if (c.call.window.kind === kind && (!latest || c.call.window.end > latest.call.window.end)) latest = c;
  }
  if (!latest) return null;
  const w = latest.call.window;
  return window?.slug === w.slug && (nowMs === 0 || nowMs / 1000 < w.end) ? { state: 'active', call: latest } : null;
}
