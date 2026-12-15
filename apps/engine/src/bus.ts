import { EventEmitter } from 'node:events';
import type { Bar, Direction, Grade, MarketKind, MarketWindow, PublishedCall } from '@dexup/core';
import type { CalloutRow } from './db/repo.ts';

/**
 * Live messages for the website (the gateway relays them). `scan` is the runner's current read for
 * a market (the "why no call" panel): the indicator tally, the grade, the win chance (`p`, `pUp`),
 * the warm-up state and the current Polymarket best asks (null when unreadable). It never carries
 * an edge. The bus carries the full read; the gateway trims it for Pro (see the scan fields).
 */
export type LiveMessage =
  | { t: 'bar'; kind: '1s'; bar: Bar }
  | { t: 'window'; window: MarketWindow; priceToBeat: number | null; priceToBeatEst: boolean }
  | {
      t: 'scan'; kind: MarketKind; agree: number; total: number; direction: Direction; grade: Grade;
      askUp: number | null; askDown: number | null;
      /**
       * Calibrated win chance in the leaning direction, and P(UP). The runner always sets both
       * (optional for older engines). Scans go to admin sockets, and to Pro sockets in public mode
       * only. For Pro the gateway (proScan) drops `p` and `pUp` unless `grade` is A+/A/B and the
       * scan is not `warming`, and sends a C or D `grade` as 'C'. Admins get everything.
       */
      p?: number; pUp?: number;
      /** The context is not yet like training (warm-up gate): no call can be published. */
      warming?: boolean;
      /**
       * Warm-up progress, set only while `warming`: bars1s/need1s reaches 600/600 exactly when the
       * 1s conditions hold (≥ 900 bars, ≥ 600 of the newest 900 traded), bars1m/need1m counts the
       * model's 1m bars with a taker split (60 needed). Sent to Pro too.
       */
      warmup?: { bars1s: number; need1s: number; bars1m: number; need1m: number };
    }
  /** `public` is false in paper mode (PUBLIC_MODE != 'true'): admins only. */
  | { t: 'callout'; call: PublishedCall; public: boolean }
  /** LOCK_IN: the called side is near $1 (hold). EXIT: sell it now (the early exit fired); `ts` = when. */
  | { t: 'event'; callId: string; type: CallEventType; value: number; ts?: number }
  /** `summary` (from the resolver) lets a browser list a result whose call it never saw. */
  | { t: 'result'; callId: string; outcome: 'WIN' | 'LOSS' | 'VOID'; summary?: ResultSummary }
  | { t: 'health'; healthy: boolean };

export interface WindowInfo {
  window: MarketWindow;
  priceToBeat: number | null;
  priceToBeatEst: boolean;
}

export type CallEventType = 'LOCK_IN' | 'EXIT';

/** An event already sent for a call (`ts` in unix seconds). */
export interface SentEvent {
  type: CallEventType;
  value: number;
  ts: number;
}

/** A call in a snapshot: the current window's, or a recently ended one still waiting for its result. */
export interface ActiveCall {
  call: PublishedCall;
  public: boolean;
  /** Events already sent, so a browser that (re)connects still shows the banners. */
  events: SentEvent[];
}

/** A settled callout as shown in recent results. */
export interface ResultSummary {
  id: string;
  kind: MarketKind;
  slug: string;
  windowStart: number;
  windowEnd: number;
  publishedSec: number;
  direction: Direction;
  grade: Grade;
  p: number;
  askAtPublish: number;
  entryFill: number | null;
  priceToBeat: number;
  outcome: 'WIN' | 'LOSS' | 'VOID';
  pnlUsd: number | null;
  public: boolean;
  /** 5m burst calls: the burst's size (the slider filters on it); null for model calls. */
  burstZ?: number | null;
  /** Sold early (the EXIT event): when, and the called side's bid then. Absent: held to the close. */
  exit?: { ts: number; value: number } | null;
}

/** 'free' means "no active subscription" (there is no free tier; such sockets are refused with 4402). */
export type Plan = 'free' | 'pro';

/** A settled callout row as a ResultSummary (outcome must be set). */
export function toResultSummary(r: CalloutRow, exit: ResultSummary['exit'] = null): ResultSummary {
  return {
    id: r.id,
    kind: r.kind as ResultSummary['kind'],
    slug: r.slug,
    windowStart: r.windowStart,
    windowEnd: r.windowEnd,
    publishedSec: Math.floor(r.publishedAt.getTime() / 1000),
    direction: r.direction as ResultSummary['direction'],
    grade: r.grade as ResultSummary['grade'],
    p: r.p,
    askAtPublish: r.askAtPublish,
    entryFill: r.entryFill,
    priceToBeat: r.priceToBeat,
    outcome: r.outcome!,
    pnlUsd: r.pnlUsd,
    public: r.public,
    burstZ: r.burstZ ?? null,
    exit,
  };
}

/** Everything the gateway sends to a browser. */
export type ServerMessage =
  | LiveMessage
  | {
      t: 'snapshot';
      windows: WindowInfo[];
      calls: ActiveCall[];
      /** Last 900 1s bars and last 300 1m bars, oldest first. */
      bars1s: Bar[];
      bars1m: Bar[];
      /** Most recent first. */
      results: ResultSummary[];
      /** Every primary feed is fresh (false: callouts are paused). */
      healthy: boolean;
    }
  | { t: 'plan'; plan: Plan };

export interface BusEvents {
  message: [LiveMessage];
}

/** In-process fan-out of live messages. A throwing listener is logged, never propagated. */
export class Bus extends EventEmitter<BusEvents> {
  listenerErrors = 0;

  constructor(private readonly log: (msg: string) => void = (m) => console.error(`[bus] ${m}`)) {
    super();
  }

  publish(msg: LiveMessage): void {
    try {
      this.emit('message', msg);
    } catch (err) {
      this.listenerErrors++;
      this.log(`listener error on ${msg.t}: ${(err as Error)?.message ?? String(err)}`);
    }
  }
}
