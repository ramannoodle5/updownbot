import { EventEmitter } from 'node:events';
import type { Bar, Direction, Grade, MarketKind, MarketWindow, PublishedCall } from '@dexup/core';
import type { CalloutRow } from './db/repo.ts';

/**
 * Live messages for the website (the gateway relays them). `scan` deliberately carries no
 * probability or edge: only the indicator tally, the grade and the current Polymarket best asks
 * (null when unreadable), so a Pro panel can show the live "Polymarket now" check.
 */
export type LiveMessage =
  | { t: 'bar'; kind: '1s'; bar: Bar }
  | { t: 'window'; window: MarketWindow; priceToBeat: number | null; priceToBeatEst: boolean }
  | {
      t: 'scan'; kind: MarketKind; agree: number; total: number; direction: Direction; grade: Grade;
      askUp: number | null; askDown: number | null;
      /**
       * Calibrated win chance in the leaning direction, and P(UP), for the "why no call" panel. Pro
       * and admin sockets only: the gateway sends scans to no one else. The runner always sets both;
       * optional for older engines.
       */
      p?: number; pUp?: number;
      /** The context is not yet like training (warm-up gate): no call can be published. */
      warming?: boolean;
      /** Warm-up progress while `warming`: collected vs needed traded 1s bars and model 1m bars. */
      warmup?: { bars1s: number; need1s: number; bars1m: number; need1m: number };
      /**
       * Admin sockets only: the gateway strips `p`, `pUp` and a C/D `grade` (sent as 'C') for Pro.
       * `grade` stays for Pro only when it is A+/A/B.
       */
    }
  /** `public` is false in paper mode (PUBLIC_MODE != 'true'): admins only. */
  | { t: 'callout'; call: PublishedCall; public: boolean }
  | { t: 'event'; callId: string; type: 'WARNING' | 'LOCK_IN'; value: number }
  /** `summary` (from the resolver) lets a browser list a result whose call it never saw. */
  | { t: 'result'; callId: string; outcome: 'WIN' | 'LOSS' | 'VOID'; summary?: ResultSummary }
  | { t: 'health'; healthy: boolean };

export interface WindowInfo {
  window: MarketWindow;
  priceToBeat: number | null;
  priceToBeatEst: boolean;
}

/** A warning or lock-in nudge already sent for a call (`ts` in unix seconds). */
export interface SentEvent {
  type: 'WARNING' | 'LOCK_IN';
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
}

export type Plan = 'free' | 'pro';

/** A settled callout row as a ResultSummary (outcome must be set). */
export function toResultSummary(r: CalloutRow): ResultSummary {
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
