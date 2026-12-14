import type { MarketKind } from '@dexup/core';
import type { OHLCV } from './bars';
import type { CallState, Outcome } from './live';
import type { ResultSummary } from '../../../engine/src/bus.ts';

/**
 * Chart colors. Canvas needs real color strings, so the chart reads the theme tokens from CSS at
 * runtime (`chartPalette`); these are only the fallbacks (spec §6.3 values). Purple is kept for the
 * accent: UP candles, markers, the price-to-beat line and buy volume. UP uses violet and DOWN rose,
 * so direction is never told by purple alone.
 */
export const CHART_COLORS = {
  up: '#A78BFA',
  upSolid: '#8B5CF6',
  down: '#F43F5E',
  text: '#EDE9FE',
  muted: '#A194C7',
  border: '#2A1C45',
} as const;

export type ChartPalette = { -readonly [K in keyof typeof CHART_COLORS]: string };

/** `#rrggbb` (or `#rgb`) with an alpha; other color strings are returned unchanged. */
export function withAlpha(color: string, a: number): string {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return color;
  const h = m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join('') : m[1]!;
  const n = Number.parseInt(h, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

/** Theme tokens (`--color-*`) as chart colors; `read` returns '' for an unset variable. */
export function chartPalette(read: (cssVar: string) => string): ChartPalette {
  const v = (name: string, fallback: string) => read(name).trim() || fallback;
  return {
    up: v('--color-accent-bright', CHART_COLORS.up),
    upSolid: v('--color-accent', CHART_COLORS.upSolid),
    down: v('--color-down', CHART_COLORS.down),
    text: v('--color-text', CHART_COLORS.text),
    muted: v('--color-muted', CHART_COLORS.muted),
    border: v('--color-border', CHART_COLORS.border),
  };
}

export interface Candle { time: number; open: number; high: number; low: number; close: number }
export interface VolPoint { time: number; value: number }

export function toCandles(bars: readonly OHLCV[]): Candle[] {
  return bars.map((b) => ({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c }));
}

/** Buy volume as positive bars and sell volume as negative bars, on one zero line. */
export function toVolume(bars: readonly OHLCV[]): { buy: VolPoint[]; sell: VolPoint[] } {
  return {
    buy: bars.map((b) => ({ time: b.t, value: b.buyVol })),
    sell: bars.map((b) => ({ time: b.t, value: -b.sellVol })),
  };
}

/** The marker label: the grade letter alone. The result is shown by the marker colour, never emoji. */
export function markerText(grade: string): string {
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
 * ▲ below the bar for UP, ▼ above the bar for DOWN. Colour is the result: win in the accent (up)
 * colour, loss in the down colour, pending or void muted. Calls the socket sent win over result rows
 * for the same id; an outcome from either is shown.
 */
export function buildMarkers(
  calls: readonly CallState[],
  results: readonly ResultSummary[],
  intervalSec: number,
  kind: MarketKind,
  colors: Pick<ChartPalette, 'up' | 'down' | 'muted'> = CHART_COLORS,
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
        color: m.outcome === 'WIN' ? colors.up : m.outcome === 'LOSS' ? colors.down : colors.muted,
        text: markerText(m.grade),
      } satisfies CallMarker;
    })
    .sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
}

/** Markers within the loaded candles, [first bar, last bar + interval): others would snap to an edge. */
export function markersInRange(markers: readonly CallMarker[], bars: readonly OHLCV[], intervalSec: number): CallMarker[] {
  const first = bars[0];
  const last = bars.at(-1);
  if (!first || !last) return [];
  return markers.filter((m) => m.time >= first.t && m.time < last.t + intervalSec);
}

/**
 * Logical (bar index) position of a time on a chart of evenly spaced bars. Exact for a bar's own
 * time, interpolated between bars, extrapolated past either end (the window end is in the future).
 */
export function logicalForTime(bars: readonly OHLCV[], t: number, intervalSec: number): number | null {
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
