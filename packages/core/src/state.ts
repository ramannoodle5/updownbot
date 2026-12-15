import config, { type CallRule } from './config';
import { burstWinRate, type Burst } from './burst';
import type { Direction, Evaluation, Grade } from './evaluate';
import { takerFee, worthIt } from './market';
import type { MarketWindow } from './types';

export interface TickInput {
  nowSec: number;
  feedsHealthy: boolean;
  priceToBeat: number | null;
  eval: Evaluation | null;
  askUp: number | null;
  askDown: number | null;
  /** Best bid of the called side (supplied by the caller). */
  bidCalled: number | null;
  /** 5m: the burst measured at the rule's second (null: none, or not measured). */
  burst?: Burst | null;
  /** The call's early-exit rule fired at this tick (measured by the caller, BurstRule.exitZ). */
  exitSignal?: boolean;
}

export type WindowPhase = 'WAITING' | 'SCANNING' | 'CALLED' | 'CLOSED';

export interface PublishedCall {
  id: string;
  window: MarketWindow;
  publishedSec: number;
  direction: Direction;
  grade: Grade;
  p: number;
  agree: number;
  reasons: string[];
  askAtPublish: number;
  maxPrice: number;
  edge: number;
  priceToBeat: number;
  modelVersion: string;
  votes: Record<string, number>;
  /** 5m burst calls: the burst's size in normal minutes (unsigned, 2 decimals); null otherwise. */
  burstZ?: number | null;
}

export interface WindowState {
  window: MarketWindow;
  phase: WindowPhase;
  call: PublishedCall | null;
  lockedIn: boolean;
  /** The call was sold early (EXIT sent): nothing more is sent for it. */
  exited: boolean;
  lastHiddenSec: number | null;
  noCall: boolean;
  /**
   * First non-null price to beat seen (Chainlink, else the exchange estimate); fixed once scanning
   * starts. Displayed and recorded on the call for settlement; the model's strike is separate
   * (FeatureContext.modelStrike).
   */
  priceToBeat: number | null;
}

/** Why an eligible eval was not published: grade below B, ask above config.maxAsk, or too little edge. */
export type HiddenReason = 'grade' | 'maxAsk' | 'edge';

export type EngineEvent =
  | { type: 'CALLOUT'; call: PublishedCall }
  | { type: 'HIDDEN'; window: MarketWindow; eval: Evaluation; reason: HiddenReason }
  | { type: 'LOCK_IN'; callId: string; bid: number }
  /** Sell the called side now (the early exit fired); `bid` is its best bid when known. */
  | { type: 'EXIT'; callId: string; bid: number | null }
  | { type: 'NO_CALL'; window: MarketWindow }
  | { type: 'CLOSED'; window: MarketWindow };

export function initWindow(window: MarketWindow): WindowState {
  return { window, phase: 'WAITING', call: null, lockedIn: false, exited: false, lastHiddenSec: null, noCall: false, priceToBeat: null };
}

/**
 * `rule`: what may make a call. Default: the market's live rule (config.callRules, all calls A+).
 * 'grades' is the model graded A+/A/B by the grade tables (the backtest's grade tuning uses it).
 */
export function stepWindow(
  s: WindowState,
  inp: TickInput,
  modelVersion: string,
  rule: CallRule = config.callRules[s.window.kind],
): { state: WindowState; events: EngineEvent[] } {
  if (s.phase === 'CLOSED') return { state: { ...s }, events: [] };

  const w = s.window;
  const now = inp.nowSec;
  const events: EngineEvent[] = [];
  const state: WindowState = { ...s };

  if (now >= w.end) {
    if (!state.call && !state.noCall) {
      state.noCall = true;
      events.push({ type: 'NO_CALL', window: w });
    }
    state.phase = 'CLOSED';
    events.push({ type: 'CLOSED', window: w });
    return { state, events };
  }

  if (s.phase === 'CALLED') {
    // Only ticks after the publish tick reach here.
    const call = s.call!;
    // No "momentum turned" warning (removed 2026-12-14). The one early exit is the measured SELL rule.
    if (state.exited) return { state, events };
    if (inp.exitSignal) {
      state.exited = true;
      events.push({ type: 'EXIT', callId: call.id, bid: inp.bidCalled });
      return { state, events };
    }
    if (!state.lockedIn && inp.bidCalled !== null && inp.bidCalled >= config.lockInBid) {
      state.lockedIn = true;
      events.push({ type: 'LOCK_IN', callId: call.id, bid: inp.bidCalled });
    }
    return { state, events };
  }

  if (state.phase === 'WAITING' && now >= w.start + config.earliestSec && inp.priceToBeat !== null) {
    state.phase = 'SCANNING';
    state.priceToBeat = inp.priceToBeat;
  }

  const lastCallableSec = w.end - config.cutoffSec[w.kind];
  if (now > lastCallableSec) {
    if (!state.noCall) {
      state.noCall = true;
      events.push({ type: 'NO_CALL', window: w });
    }
    return { state, events };
  }

  if (state.phase !== 'SCANNING' || !inp.feedsHealthy) return { state, events };

  // Only the market's call rule makes a call (config.callRules); every published call is A+.
  const sec = now - w.start;
  const ev = inp.eval;
  let pick: { direction: Direction; grade: Grade; p: number; agree: number; reasons: string[]; votes: Record<string, number>; version: string; ev: Evaluation | null; burstZ?: number };
  if (rule === 'grades') {
    if (!ev) return { state, events };
    if (ev.grade !== 'A+' && ev.grade !== 'A' && ev.grade !== 'B') {
      emitHidden(state, events, ev, 'grade', now);
      return { state, events };
    }
    pick = { direction: ev.direction, grade: ev.grade, p: ev.p, agree: ev.agree, reasons: [...ev.reasons], votes: ev.votes, version: modelVersion, ev };
  } else if (rule.type === 'burst') {
    const b = inp.burst;
    if (!b || sec < rule.atSec || sec > rule.atSec + rule.lateSec) {
      if (ev && ev.grade !== 'C' && ev.grade !== 'D') emitHidden(state, events, ev, 'grade', now);
      return { state, events };
    }
    const sign = b.direction === 'UP' ? 1 : -1;
    const votes = ev ? ev.votes : {};
    const agree = Object.values(votes).filter((v) => v * sign >= config.minVoteAbs).length;
    const moves = Math.abs(b.z).toFixed(1);
    pick = {
      direction: b.direction, grade: 'A+', p: burstWinRate(Math.abs(b.z)), agree, votes, version: rule.version, ev,
      burstZ: Math.round(Math.abs(b.z) * 100) / 100,
      reasons: [
        `Bitcoin moved ${moves}× a normal minute ${b.direction === 'UP' ? 'up' : 'down'} in the last minute`,
        ...(ev && ev.direction === b.direction ? ev.reasons.slice(0, 2) : []),
      ],
    };
  } else {
    if (!ev) return { state, events };
    if (ev.p < rule.minP || ev.agree / ev.total < rule.minAgree || sec > rule.latestSec) {
      if (ev.grade !== 'C' && ev.grade !== 'D') emitHidden(state, events, ev, 'grade', now);
      return { state, events };
    }
    pick = { direction: ev.direction, grade: 'A+', p: ev.p, agree: ev.agree, reasons: [...ev.reasons], votes: ev.votes, version: modelVersion, ev };
  }

  const ask = pick.direction === 'UP' ? inp.askUp : inp.askDown;
  if (ask === null) return { state, events };

  const ptb = state.priceToBeat;
  if (ptb === null) return { state, events };

  const wi = worthIt(pick.p, ask, takerFee, w.kind); // the market's own minEdge
  if (rule !== 'grades' && rule.type === 'burst' && rule.edgeCheck === false) {
    wi.pass = ask <= config.maxAsk; // the price cap only
    wi.maxPrice = config.maxAsk;
  }
  if (!wi.pass) {
    if (pick.ev) emitHidden(state, events, pick.ev, ask > config.maxAsk ? 'maxAsk' : 'edge', now);
    return { state, events };
  }

  const call: PublishedCall = {
    id: w.slug,
    window: w,
    publishedSec: now,
    direction: pick.direction,
    grade: pick.grade,
    p: pick.p,
    agree: pick.agree,
    reasons: pick.reasons,
    askAtPublish: ask,
    maxPrice: wi.maxPrice,
    edge: wi.edge,
    priceToBeat: ptb,
    modelVersion: pick.version,
    votes: { ...pick.votes },
    burstZ: pick.burstZ ?? null,
  };
  state.call = call;
  state.phase = 'CALLED';
  events.push({ type: 'CALLOUT', call });
  return { state, events };
}

function emitHidden(
  state: WindowState,
  events: EngineEvent[],
  ev: Evaluation,
  reason: HiddenReason,
  now: number,
): void {
  if (state.lastHiddenSec !== null && now - state.lastHiddenSec < config.hiddenEverySec) return;
  state.lastHiddenSec = now;
  events.push({ type: 'HIDDEN', window: state.window, eval: ev, reason });
}
