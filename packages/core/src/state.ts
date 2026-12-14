import config from './config';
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
}

export interface WindowState {
  window: MarketWindow;
  phase: WindowPhase;
  call: PublishedCall | null;
  warned: boolean;
  lockedIn: boolean;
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
  | { type: 'WARNING'; callId: string; p: number }
  | { type: 'LOCK_IN'; callId: string; bid: number }
  | { type: 'NO_CALL'; window: MarketWindow }
  | { type: 'CLOSED'; window: MarketWindow };

export function initWindow(window: MarketWindow): WindowState {
  return { window, phase: 'WAITING', call: null, warned: false, lockedIn: false, lastHiddenSec: null, noCall: false, priceToBeat: null };
}

export function stepWindow(
  s: WindowState,
  inp: TickInput,
  modelVersion: string,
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
    if (!state.warned && inp.eval) {
      const pCalled = call.direction === 'UP' ? inp.eval.pUp : 1 - inp.eval.pUp;
      if (pCalled < config.warnBelowP) {
        state.warned = true;
        events.push({ type: 'WARNING', callId: call.id, p: pCalled });
      }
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

  if (state.phase !== 'SCANNING' || !inp.feedsHealthy || !inp.eval) return { state, events };

  const ev = inp.eval;
  const gradeOk = ev.grade === 'A+' || ev.grade === 'A' || ev.grade === 'B';
  if (!gradeOk) {
    emitHidden(state, events, ev, 'grade', now);
    return { state, events };
  }
  const ask = ev.direction === 'UP' ? inp.askUp : inp.askDown;
  if (ask === null) return { state, events };

  const ptb = state.priceToBeat;
  if (ptb === null) return { state, events };

  const wi = worthIt(ev.p, ask, takerFee, w.kind); // the market's own minEdge
  if (!wi.pass) {
    emitHidden(state, events, ev, ask > config.maxAsk ? 'maxAsk' : 'edge', now);
    return { state, events };
  }

  const call: PublishedCall = {
    id: w.slug,
    window: w,
    publishedSec: now,
    direction: ev.direction,
    grade: ev.grade,
    p: ev.p,
    agree: ev.agree,
    reasons: [...ev.reasons],
    askAtPublish: ask,
    maxPrice: wi.maxPrice,
    edge: wi.edge,
    priceToBeat: ptb,
    modelVersion,
    votes: { ...ev.votes },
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
