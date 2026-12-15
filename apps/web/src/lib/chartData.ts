import type { Direction, MarketKind } from '@dexup/core';
import type { OHLCV } from './bars';
import { localTime } from './callCopy';
import { cents } from './format';
import type { CallState, LiveEvent, Outcome } from './live';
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
  /** Sold early (the EXIT): when (unix s) and the bid then (0 = unknown). Null: held to the close. */
  exit: { ts: number; value: number } | null;
}

/** "BUY UP 62¢". */
export function buyLabel(t: Pick<ChartTrade, 'direction' | 'entry'>): string {
  return `BUY ${t.direction} ${cents(t.entry)}`;
}

/**
 * The exit: "SELL 41¢" when sold early; otherwise held to the close: "SELL 12:25 AM" while open,
 * then "SELL · WON", "SELL · LOST" or "SELL · VOID".
 */
export function sellLabel(t: Pick<ChartTrade, 'endSec' | 'outcome' | 'exit'>, timeZone?: string): string {
  if (t.exit) return t.exit.value > 0 ? `SELL ${cents(t.exit.value)}` : 'SELL';
  if (t.outcome === 'WIN') return 'SELL · WON';
  if (t.outcome === 'LOSS') return 'SELL · LOST';
  if (t.outcome === 'VOID') return 'SELL · VOID';
  return `SELL ${localTime(t.endSec, timeZone)}`;
}

/** The chart's BUY label: the call's side only ("BUY UP"), like a trading chart's signal. */
export function buyTagText(t: Pick<ChartTrade, 'direction'>): string {
  return `BUY ${t.direction}`;
}

/** The chart's SELL label. */
export const SELL_TAG = 'SELL';

/**
 * The candle the trade's SELL goes on: the early exit's candle; else, once the window has closed
 * (a candle at or past its end exists, or the result is in), the window's last candle. Polymarket
 * can take a few minutes to post the result, and the SELL should not wait for it. Null while the
 * call is still running.
 */
export function sellCandle(
  t: Pick<ChartTrade, 'endSec' | 'outcome' | 'exit'>, intervalSec: number, lastBarT: number | null,
): number | null {
  if (t.exit) return Math.floor(t.exit.ts / intervalSec) * intervalSec;
  const closed = t.outcome !== null || (lastBarT !== null && lastBarT + intervalSec > t.endSec);
  return closed ? exitCandle(t.endSec, intervalSec) : null;
}

/** Start time of the window's last candle: where a settled trade's exit is drawn. */
export function exitCandle(endSec: number, intervalSec: number): number {
  return Math.floor((endSec - 1) / intervalSec) * intervalSec;
}

/**
 * This market's shown (A+) calls as trades, oldest first. Calls the socket sent win over result
 * rows for the same id; an outcome from either is shown.
 */
export function buildTrades(
  calls: readonly CallState[], results: readonly ResultSummary[], kind: MarketKind, events: readonly LiveEvent[] = [],
): ChartTrade[] {
  const byId = new Map<string, ChartTrade>();
  for (const r of results) {
    if (r.kind !== kind || !isShownGrade(r.grade)) continue;
    byId.set(r.id, {
      id: r.id, direction: r.direction, entrySec: r.publishedSec, endSec: r.windowEnd, priceToBeat: r.priceToBeat,
      entry: r.entryFill ?? r.askAtPublish, outcome: r.outcome, exit: r.exit ?? null,
    });
  }
  for (const c of calls) {
    const k = c.call;
    if (k.window.kind !== kind || !isShownGrade(k.grade)) continue;
    const prev = byId.get(k.id);
    byId.set(k.id, {
      id: k.id, direction: k.direction, entrySec: k.publishedSec, endSec: k.window.end, priceToBeat: k.priceToBeat,
      entry: prev?.entry ?? k.askAtPublish, outcome: c.outcome ?? prev?.outcome ?? null, exit: prev?.exit ?? null,
    });
  }
  for (const e of events) {
    const t = byId.get(e.callId);
    if (t && e.type === 'EXIT' && !t.exit && e.ts !== undefined) byId.set(t.id, { ...t, exit: { ts: e.ts, value: e.value } });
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
