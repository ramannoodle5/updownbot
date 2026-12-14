import type { Bar, MarketKind } from '@dexup/core';
import type { CallState, Outcome } from './live';
import type { ResultSummary } from '../../../engine/src/bus.ts';

/** Chart colors (spec §6.3): UP uses the bright violet, DOWN the rose, so direction is never purple alone. */
export const CHART_COLORS = {
  up: '#A78BFA',
  upSolid: '#8B5CF6',
  down: '#F43F5E',
  text: '#EDE9FE',
  muted: '#A194C7',
  border: '#2A1C45',
  grid: 'rgba(42, 28, 69, 0.45)',
  sellVol: 'rgba(161, 148, 199, 0.45)',
  buyVol: 'rgba(139, 92, 246, 0.75)',
} as const;

export interface Candle { time: number; open: number; high: number; low: number; close: number }
export interface VolPoint { time: number; value: number }

export function toCandles(bars: readonly Bar[]): Candle[] {
  return bars.map((b) => ({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c }));
}

/** Buy volume as positive bars and sell volume as negative bars, on one zero line. */
export function toVolume(bars: readonly Bar[]): { buy: VolPoint[]; sell: VolPoint[] } {
  return {
    buy: bars.map((b) => ({ time: b.t, value: b.buyVol })),
    sell: bars.map((b) => ({ time: b.t, value: -b.sellVol })),
  };
}

/** Grade letter, plus ✅/❌ once the call has settled. */
export function markerText(grade: string, outcome: Outcome | null): string {
  if (outcome === 'WIN') return `${grade} ✅`;
  if (outcome === 'LOSS') return `${grade} ❌`;
  if (outcome === 'VOID') return `${grade} void`;
  return grade;
}

export interface CallMarker {
  id: string;
  time: number;
  position: 'aboveBar' | 'belowBar';
  shape: 'arrowUp' | 'arrowDown';
  color: string;
  text: string;
}

/**
 * One marker per call of this market at its publish time (snapped to the candle that holds it):
 * ▲ below the bar for UP, ▼ above the bar for DOWN. Calls the socket sent win over result rows
 * for the same id; an outcome from either is shown.
 */
export function buildMarkers(
  calls: readonly CallState[],
  results: readonly ResultSummary[],
  intervalSec: number,
  kind: MarketKind,
): CallMarker[] {
  const byId = new Map<string, { publishedSec: number; direction: 'UP' | 'DOWN'; grade: string; outcome: Outcome | null }>();
  for (const r of results) {
    if (r.kind !== kind) continue;
    byId.set(r.id, { publishedSec: r.publishedSec, direction: r.direction, grade: r.grade, outcome: r.outcome });
  }
  for (const c of calls) {
    if (c.call.window.kind !== kind) continue;
    const prev = byId.get(c.call.id);
    byId.set(c.call.id, {
      publishedSec: c.call.publishedSec,
      direction: c.call.direction,
      grade: c.call.grade,
      outcome: c.outcome ?? prev?.outcome ?? null,
    });
  }
  return [...byId.entries()]
    .map(([id, m]) => {
      const up = m.direction === 'UP';
      return {
        id,
        time: Math.floor(m.publishedSec / intervalSec) * intervalSec,
        position: up ? 'belowBar' : 'aboveBar',
        shape: up ? 'arrowUp' : 'arrowDown',
        color: up ? CHART_COLORS.up : CHART_COLORS.down,
        text: markerText(m.grade, m.outcome),
      } satisfies CallMarker;
    })
    .sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
}

/**
 * Logical (bar index) position of a time on a chart of evenly spaced bars. Exact for a bar's own
 * time, interpolated between bars, extrapolated past either end (the window end is in the future).
 */
export function logicalForTime(bars: readonly Bar[], t: number, intervalSec: number): number | null {
  const n = bars.length;
  if (n === 0) return null;
  const first = bars[0]!.t;
  const last = bars[n - 1]!.t;
  if (t <= first) return (t - first) / intervalSec;
  if (t >= last) return n - 1 + (t - last) / intervalSec;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (bars[mid]!.t <= t) lo = mid;
    else hi = mid;
  }
  const a = bars[lo]!.t;
  const b = bars[hi]!.t;
  return lo + (t - a) / (b - a);
}
