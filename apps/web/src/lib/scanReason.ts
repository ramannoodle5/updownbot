import {
  config, gradeRules, takerFee, worthIt, type Direction, type Grade, type MarketKind, type MarketWindow,
} from '@dexup/core';
import { centsFloor } from './dash';

/** Warm-up progress the engine sends while `warming`: collected vs needed 1s and 1m bars. */
export interface WarmupProgress {
  bars1s: number;
  need1s: number;
  bars1m: number;
  need1m: number;
}

/**
 * The live scan as the panel reads it. `p` (win chance), `warming` and `warmup` are optional: the
 * gateway sends `p` to Pro only for an A+/A/B read (C and D arrive as 'C'), and older engines send
 * neither flag. Every message below works without them.
 */
export interface ScanRead {
  kind: MarketKind;
  direction: Direction;
  grade: Grade;
  agree: number;
  total: number;
  askUp: number | null;
  askDown: number | null;
  p?: number;
  warming?: boolean;
  warmup?: WarmupProgress;
}

/** What the admin-only "live read (not a call)" box shows. */
export interface AdminRead {
  lean: Direction;
  /** Whole percent, or null when the scan carries no p. */
  winChance: number | null;
  grade: Grade;
  agree: number;
  total: number;
}

export interface NoCallRead {
  /** "Leaning UP" / "Leaning DOWN" from the live read, or "No call yet for this window" without one. */
  headline: string;
  /** The live read's direction (not a call), or null while there is no read or the engine warms up. */
  lean: Direction | null;
  /** One muted line on why there is no call yet. */
  reason: string;
  agree: number;
  total: number;
  /** Admin only (null for Pro): the live read behind the reason. It is not a call. */
  adminRead: AdminRead | null;
}

export const NO_CALL_HEADLINE = 'No call yet for this window';

/** "Leaning UP": the headline while there is no call but there is a live read. */
export function leanHeadline(d: Direction): string {
  return `Leaning ${d}`;
}

const SHOWN: readonly Grade[] = ['A+', 'A', 'B'];

/** Seconds as m:ss ("0:05", "1:00", "3:00"). */
function mss(sec: number): string {
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

/** "Calls can come from 0:05 until 1:00 before close" (from config.earliestSec / cutoffSec). */
export function callWindowRule(kind: MarketKind): string {
  return `Calls can come from ${mss(config.earliestSec)} until ${mss(config.cutoffSec[kind])} before close`;
}

/**
 * "Warming up: 23 of 60 minutes collected (about 37 min left)". The bottleneck is whichever of the
 * 1s and 1m counts needs longer (one 1s bar = 1 s, one 1m bar = 60 s); without progress the engine
 * only says it is collecting.
 */
export function warmupLine(w: WarmupProgress | undefined): string {
  const ok = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  if (!w || ![w.bars1s, w.need1s, w.bars1m, w.need1m].every(ok)) return 'Warming up: collecting data';
  const left1s = Math.max(0, w.need1s - w.bars1s);
  const left1m = Math.max(0, w.need1m - w.bars1m) * 60;
  const oneMinute = left1m >= left1s;
  const leftSec = Math.max(left1s, left1m);
  if (leftSec <= 0) return 'Warming up: almost ready';
  const have = oneMinute ? Math.min(w.bars1m, w.need1m) : Math.floor(Math.min(w.bars1s, w.need1s) / 60);
  const need = oneMinute ? w.need1m : Math.ceil(w.need1s / 60);
  const left = leftSec < 60 ? 'under a minute left' : `about ${Math.ceil(leftSec / 60)} min left`;
  return `Warming up: ${have} of ${need} minutes collected (${left})`;
}

/** Who reads the panel: admins (ADMIN_USER_IDS or the dev LOCAL_USER) also get the live read. */
export interface ScanViewer {
  admin: boolean;
}

/**
 * Why the bot has not posted a call yet, in words a non-trader can follow. The headline names the
 * live lean (never a grade or win chance: those go to admins only, in `adminRead`), so between calls
 * the panel says which way the read leans. No lean without a read or while warming up. Grade cutoffs
 * and the worth-it edge are the scan's own market's (5m and 15m are different markets).
 */
export function whyNoCall(
  scan: ScanRead | null,
  at: { nowSec: number; window: MarketWindow | null },
  viewer: ScanViewer = { admin: false },
): NoCallRead {
  const total = scan?.total ?? 31;
  const hasP = typeof scan?.p === 'number' && Number.isFinite(scan.p);
  const adminRead: AdminRead | null = viewer.admin && scan
    ? { lean: scan.direction, winChance: hasP ? Math.round(scan.p! * 100) : null, grade: scan.grade, agree: scan.agree, total }
    : null;
  const lean = scan && !scan.warming ? scan.direction : null;
  const headline = lean ? leanHeadline(lean) : NO_CALL_HEADLINE;
  const done = (reason: string): NoCallRead => ({ headline, lean, reason, agree: scan?.agree ?? 0, total, adminRead });
  if (!scan) return done('Waiting for live data…');
  if (scan.warming) return done(warmupLine(scan.warmup));

  const w = at.window;
  if (w) {
    if (at.nowSec < w.start + config.earliestSec) return done(`Window just opened: calls can start at ${mss(config.earliestSec)}`);
    if (at.nowSec > w.end - config.cutoffSec[w.kind]) {
      return done(`Too late for this window: calls stop ${mss(config.cutoffSec[w.kind])} before close`);
    }
  }

  if (!SHOWN.includes(scan.grade)) {
    const b = gradeRules(scan.kind).B;
    const need = Math.ceil(b.minAgree * total - 1e-9);
    return done(`Not strong enough yet: needs ${Math.round(b.minP * 100)}% and ${need}/${total} for a B`);
  }

  const ask = scan.direction === 'UP' ? scan.askUp : scan.askDown;
  if (ask === null) return done("Polymarket's price can't be read right now");
  if (!hasP) return done("Checking whether Polymarket's price is worth paying");
  const wi = worthIt(scan.p!, ask, takerFee, scan.kind);
  if (!wi.pass) {
    return done(`Price too high: Polymarket is at ${Math.round(ask * 100)}¢, worth it only up to ${centsFloor(Math.max(0, wi.maxPrice))}`);
  }
  return done('Strong read at a fair price: a call can post any second');
}
