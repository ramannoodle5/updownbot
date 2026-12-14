import type { Direction } from '@dexup/core';
import type { ResultSummary } from '../../../engine/src/bus.ts';
import type { ScanMessage } from './live';

/** Rounds down, so "worth it up to" never overstates the limit (float error tolerated: 0.57 → 57¢). */
export function centsFloor(price: number): string {
  return `${Math.floor(price * 100 + 1e-9)}¢`;
}

/** The live best ask for the called side, from this market's latest scan (Pro only), or null. */
export function askFor(scan: ScanMessage | null, direction: Direction): number | null {
  if (!scan) return null;
  const ask = direction === 'UP' ? scan.askUp : scan.askDown;
  return typeof ask === 'number' && Number.isFinite(ask) ? ask : null;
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
