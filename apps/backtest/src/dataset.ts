import {
  type Bar,
  type MarketKind,
  buildContext,
  buildFeatures,
  computeVotes,
  config,
  twap60,
  windowFor,
  windowLenSec,
} from '@dexup/core';

/** UTC date (YYYY-MM-DD) of a unix second. */
export const dateOf = (tSec: number): string => new Date(tSec * 1000).toISOString().slice(0, 10);

/** 1s bars of history every sample needs: 300 1m bars, as the live engine keeps. */
export const WARMUP_SEC = 18_000;

export interface Dataset {
  X: Float64Array[];
  y: Uint8Array;
  meta: { slug: string; tSec: number }[];
}

const flat = (t: number, p: number): Bar => ({
  t, o: p, h: p, l: p, c: p,
  buyVol: 0, sellVol: 0, trades: 0, bigBuyVol: 0, bigSellVol: 0,
  venueDelta: { 'binance-fut': 0, 'binance-spot': 0, coinbase: 0, bybit: 0 },
});

/**
 * Appends `next` to the second-contiguous buffer `buf`: bars already covered are dropped and
 * missing seconds (e.g. between two day files) become flat bars at the last close.
 */
export function appendFilled(buf: Bar[], next: Bar[]): void {
  for (const b of next) {
    const last = buf[buf.length - 1];
    if (last && b.t <= last.t) continue;
    if (last) for (let t = last.t + 1; t < b.t; t++) buf.push(flat(t, buf[buf.length - 1]!.c));
    buf.push(b);
  }
}

/** A TWAP span needs at least this many seconds with real trades (flat-filled gaps don't count). */
export const MIN_TRADED_SEC = 30;

/**
 * Mean close of the 60 bars before `atSec` in a contiguous buffer; null if fewer than 30 bars, or
 * fewer than MIN_TRADED_SEC of them had trades (the span is mostly a flat-filled gap).
 */
function twapAt(buf: Bar[], atSec: number): number | null {
  const t0 = buf[0]!.t;
  const from = Math.max(0, atSec - 60 - t0);
  const to = Math.max(0, Math.min(buf.length, atSec - t0));
  const span = buf.slice(from, to);
  if (span.filter((b) => b.trades > 0).length < MIN_TRADED_SEC) return null;
  return twap60(span, atSec);
}

/**
 * Walks windows over a stream of day bar arrays (oldest first) with a rolling buffer, calling
 * `onWindow` for each window whose start and end TWAPs both exist (each span with ≥ 30 traded seconds).
 * The buffer keeps `keepSec` seconds before the next window's start.
 */
function walkWindows(
  days: Iterable<Bar[]>,
  kind: MarketKind,
  keepSec: number,
  onWindow: (buf: Bar[], w: ReturnType<typeof windowFor>, label: 0 | 1, twapStart: number) => void,
): void {
  const len = windowLenSec(kind);
  const buf: Bar[] = [];
  let next: number | null = null;
  for (const day of days) {
    appendFilled(buf, day);
    if (!buf.length) continue;
    if (next === null) next = windowFor(kind, buf[0]!.t).start;
    const lastT = buf[buf.length - 1]!.t;
    for (; next + len <= lastT + 1; next += len) {
      const w = windowFor(kind, next);
      const a = twapAt(buf, w.start);
      const b = twapAt(buf, w.end);
      if (a === null || b === null) continue;
      onWindow(buf, w, b >= a ? 1 : 0, a);
    }
    const drop = next - keepSec - 60 - buf[0]!.t;
    if (drop > 0) buf.splice(0, drop);
  }
}

/**
 * One row per `sampleEverySec` inside [start+5, end−cutoff] of every window with full warm-up.
 * Features see only bars with t < tSec (buildContext gets exactly the WARMUP_SEC bars before it);
 * the label is twap60(end) ≥ twap60(start) and the price to beat is the exchange twap60(start).
 * No book or derivatives history exists, so those inputs are null (their votes read 0).
 */
export function buildDataset(days: Iterable<Bar[]>, kind: MarketKind, sampleEverySec = 5): Dataset {
  const X: Float64Array[] = [];
  const y: number[] = [];
  const meta: Dataset['meta'] = [];
  walkWindows(days, kind, WARMUP_SEC, (buf, w, label, twapStart) => {
    const t0 = buf[0]!.t;
    for (let tSec = w.start + config.earliestSec; tSec <= w.end - config.cutoffSec[kind]; tSec += sampleEverySec) {
      const i = tSec - t0;
      if (i < WARMUP_SEC) continue;
      const ctx = buildContext({
        nowSec: tSec,
        window: w,
        priceToBeat: twapStart,
        bars1s: buf.slice(i - WARMUP_SEC, i),
        book: null,
        deriv: null,
      });
      X.push(Float64Array.from(buildFeatures(ctx, computeVotes(ctx))));
      y.push(label);
      meta.push({ slug: w.slug, tSec });
    }
  });
  return { X, y: Uint8Array.from(y), meta };
}

/** Our label for every window whose start and end TWAPs exist (no warm-up needed). */
export function windowLabels(days: Iterable<Bar[]>, kind: MarketKind): { slug: string; start: number; label: 0 | 1 }[] {
  const out: { slug: string; start: number; label: 0 | 1 }[] = [];
  walkWindows(days, kind, 0, (_buf, w, label) => out.push({ slug: w.slug, start: w.start, label }));
  return out;
}
