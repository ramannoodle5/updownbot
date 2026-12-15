import type { Direction, MarketKind } from '@dexup/core';
import type { OHLCV } from './bars';
import { localTime } from './callCopy';
import { cents } from './format';
import type { CallState, Outcome } from './live';
import { isShownGrade } from './stats';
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

/**
 * One call on the chart, drawn as a trade: a BUY tag on the candle it was called, a zone to the
 * window's close on the winning side of the price to beat, and a CLOSE tag with the result.
 */
export interface ChartTrade {
  id: string;
  direction: Direction;
  /** When the call was made (unix s). */
  entrySec: number;
  /** The window's close (unix s): the exit (holding to the close made more than selling early). */
  endSec: number;
  priceToBeat: number;
  /** What a share cost: the 10 s fill when known, else the ask when the call was made. */
  entry: number;
  outcome: Outcome | null;
}

/** "BUY UP 62¢". */
export function buyLabel(t: Pick<ChartTrade, 'direction' | 'entry'>): string {
  return `BUY ${t.direction} ${cents(t.entry)}`;
}

/** Profit on a winning share bought at `entry`, in percent: 62¢ gives 61 (pays $1). */
export function winPct(entry: number): number {
  return Math.round((1 / entry - 1) * 100);
}

/** A settled call in one tag: "UP 76¢ · WON +32%", "DOWN 52¢ · LOST", "UP 60¢ · VOID". */
export function settledLabel(t: Pick<ChartTrade, 'direction' | 'entry' | 'outcome'>): string {
  const r = t.outcome === 'WIN' ? `WON +${winPct(t.entry)}%` : t.outcome === 'LOSS' ? 'LOST' : 'VOID';
  return `${t.direction} ${cents(t.entry)} · ${r}`;
}

/** "CLOSE 12:25 AM" while open, then "WON +61%", "LOST" or "VOID". */
export function closeLabel(t: Pick<ChartTrade, 'endSec' | 'entry' | 'outcome'>, timeZone?: string): string {
  if (t.outcome === 'WIN') return `WON +${winPct(t.entry)}%`;
  if (t.outcome === 'LOSS') return 'LOST';
  if (t.outcome === 'VOID') return 'VOID';
  return `CLOSE ${localTime(t.endSec, timeZone)}`;
}

/**
 * This market's shown (A+) calls as trades, oldest first. Calls the socket sent win over result
 * rows for the same id; an outcome from either is shown.
 */
export function buildTrades(calls: readonly CallState[], results: readonly ResultSummary[], kind: MarketKind): ChartTrade[] {
  const byId = new Map<string, ChartTrade>();
  for (const r of results) {
    if (r.kind !== kind || !isShownGrade(r.grade)) continue;
    byId.set(r.id, {
      id: r.id, direction: r.direction, entrySec: r.publishedSec, endSec: r.windowEnd, priceToBeat: r.priceToBeat,
      entry: r.entryFill ?? r.askAtPublish, outcome: r.outcome,
    });
  }
  for (const c of calls) {
    const k = c.call;
    if (k.window.kind !== kind || !isShownGrade(k.grade)) continue;
    const prev = byId.get(k.id);
    byId.set(k.id, {
      id: k.id, direction: k.direction, entrySec: k.publishedSec, endSec: k.window.end, priceToBeat: k.priceToBeat,
      entry: prev?.entry ?? k.askAtPublish, outcome: c.outcome ?? prev?.outcome ?? null,
    });
  }
  return [...byId.values()].sort((a, b) => a.entrySec - b.entrySec || a.id.localeCompare(b.id));
}

/** Trades whose call falls within the loaded candles, [first bar, last bar + interval). */
export function tradesInRange(trades: readonly ChartTrade[], bars: readonly OHLCV[], intervalSec: number): ChartTrade[] {
  const first = bars[0];
  const last = bars.at(-1);
  if (!first || !last) return [];
  return trades.filter((t) => t.entrySec >= first.t && t.entrySec < last.t + intervalSec);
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
