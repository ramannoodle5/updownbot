import { config, worthIt, type Direction, type Grade, type MarketKind, type MarketWindow } from '@dexup/core';
import { centsFloor } from './dash';

/**
 * The live scan as the panel reads it. `p` (win chance) and `warming` are optional: the engine
 * may not send them yet, and every message below still works without them.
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
}

export interface NoCallRead {
  lean: Direction | null;
  /**
   * Win chance in whole percent, or null when the scan does not carry it. For Pro it is also null
   * for a read below B and for any read while warming: only admins see those numbers.
   */
  winChance: number | null;
  /** The grade letter; for Pro a C/D read reads "below B" (C and D are internal only). */
  grade: Grade | 'below B' | null;
  agree: number;
  total: number;
  /** One plain line on why there is no call yet. */
  reason: string;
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

/** Who reads the panel: admins (ADMIN_USER_IDS or the dev LOCAL_USER) see the internal C/D grades and p. */
export interface ScanViewer {
  admin: boolean;
}

/**
 * Why the bot has not posted a call yet, in words a non-trader can follow. The viewer defaults to
 * Pro: C/D grades and the win chance of a read below B (or of any read while warming) stay hidden.
 */
export function whyNoCall(
  scan: ScanRead | null,
  at: { nowSec: number; window: MarketWindow | null },
  viewer: ScanViewer = { admin: false },
): NoCallRead {
  const total = scan?.total ?? 31;
  const belowB = !!scan && !SHOWN.includes(scan.grade);
  const pHidden = !viewer.admin && (belowB || !!scan?.warming);
  const base = {
    lean: scan?.direction ?? null,
    winChance: typeof scan?.p === 'number' && !pHidden ? Math.round(scan.p * 100) : null,
    grade: scan ? (belowB && !viewer.admin ? 'below B' as const : scan.grade) : null,
    agree: scan?.agree ?? 0,
    total,
  };
  const done = (reason: string): NoCallRead => ({ ...base, reason });
  if (!scan) return done('Waiting for live data…');
  if (scan.warming) return done('Warming up: collecting data');

  const w = at.window;
  if (w) {
    if (at.nowSec < w.start + config.earliestSec) return done(`Window just opened: calls can start at ${mss(config.earliestSec)}`);
    if (at.nowSec > w.end - config.cutoffSec[w.kind]) {
      return done(`Too late for this window: calls stop ${mss(config.cutoffSec[w.kind])} before close. The next window starts soon.`);
    }
  }

  if (belowB) {
    const b = config.grades.B;
    const need = Math.ceil(b.minAgree * total - 1e-9);
    return done(`Not strong enough yet: needs ${Math.round(b.minP * 100)}% and ${need}/${total} indicators for a B`);
  }

  const ask = scan.direction === 'UP' ? scan.askUp : scan.askDown;
  if (ask === null) return done("Good read, but Polymarket's price can't be read right now");
  if (typeof scan.p !== 'number') return done("Good read: checking whether Polymarket's price is worth paying");
  const wi = worthIt(scan.p, ask);
  if (!wi.pass) {
    // Pro: the price and what it is worth, in cents. Admin: also the p behind it.
    const pNote = viewer.admin ? ` at a ${Math.round(scan.p * 100)}% win chance` : '';
    return done(`Good read, but Polymarket's price (${Math.round(ask * 100)}¢) is above what it's worth (${centsFloor(wi.maxPrice)}${pNote})`);
  }
  return done('Good read at a good price: a call can post any second');
}
