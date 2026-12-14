import { resample, type Bar, type MarketKind, type MarketWindow, type PublishedCall } from '@dexup/core';
import { useEffect, useMemo, useReducer, useState } from 'react';
import type { LiveMessage, Plan, ResultSummary, ServerMessage, WindowInfo } from '../../../engine/src/bus.ts';
import { LiveConnection, type LiveStatus } from './liveSocket';
import { createSupabaseBrowser } from './supabase/client';

export type { LiveStatus } from './liveSocket';
export { backoffMs } from './liveSocket';

export type Outcome = ResultSummary['outcome'];
export type ScanMessage = Extract<LiveMessage, { t: 'scan' }>;

/** A callout the socket sent (live for Pro, 15 minutes late for free), with its outcome once known. */
export interface CallState {
  call: PublishedCall;
  public: boolean;
  outcome: Outcome | null;
}

export interface LiveEvent {
  callId: string;
  type: 'WARNING' | 'LOCK_IN';
  value: number;
}

/** Everything the gateway has told this tab, for both markets. */
export interface LiveState {
  /** Plan the gateway applied to this socket; null until it says. */
  plan: Plan | null;
  /** A snapshot has arrived. */
  ready: boolean;
  windows: Partial<Record<MarketKind, WindowInfo>>;
  /** Oldest first. */
  calls: CallState[];
  /** Settled calls, most recent first. */
  results: ResultSummary[];
  events: LiveEvent[];
  scan: Partial<Record<MarketKind, ScanMessage>>;
  bars1s: Bar[];
  bars15s: Bar[];
  bars1m: Bar[];
  healthy: boolean;
}

export const BARS_1S_CAP = 900;
export const BARS_15S_CAP = 240;
export const BARS_1M_CAP = 360;
const CALLS_CAP = 60;
const RESULTS_CAP = 50;
const EVENTS_CAP = 100;

export const initialLive: LiveState = {
  plan: null,
  ready: false,
  windows: {},
  calls: [],
  results: [],
  events: [],
  scan: {},
  bars1s: [],
  bars15s: [],
  bars1m: [],
  healthy: true,
};

const tail = <T>(xs: T[], cap: number): T[] => (xs.length > cap ? xs.slice(-cap) : xs);

/** Folds one 1s bar into a resampled series: updates the last candle or starts a new one. */
function foldBar(bars: Bar[], b: Bar, sec: 15 | 60, cap: number): Bar[] {
  const last = bars.at(-1);
  const bucket = Math.floor(b.t / sec) * sec;
  if (last && bucket < last.t) return bars;
  if (last && bucket === last.t) return [...bars.slice(0, -1), ...resample([last, b], sec)];
  return tail([...bars, ...resample([b], sec)], cap);
}

function summaryOf(c: CallState, outcome: Outcome): ResultSummary {
  const k = c.call;
  return {
    id: k.id, kind: k.window.kind, slug: k.window.slug, windowStart: k.window.start, windowEnd: k.window.end,
    publishedSec: k.publishedSec, direction: k.direction, grade: k.grade, p: k.p, askAtPublish: k.askAtPublish,
    entryFill: null, priceToBeat: k.priceToBeat, outcome, pnlUsd: null, public: c.public,
  };
}

/** Pure reducer: a gateway message applied to the tab's live state. */
export function reduceLive(s: LiveState, msg: ServerMessage): LiveState {
  switch (msg.t) {
    case 'snapshot': {
      const outcomes = new Map(msg.results.map((r) => [r.id, r.outcome]));
      const calls = msg.calls
        .map((c) => ({ call: c.call, public: c.public, outcome: outcomes.get(c.call.id) ?? null }))
        .sort((a, b) => a.call.publishedSec - b.call.publishedSec);
      const ids = new Set(calls.map((c) => c.call.id));
      const windows: LiveState['windows'] = {};
      for (const w of msg.windows) windows[w.window.kind] = w;
      return {
        ...s,
        ready: true,
        windows,
        calls,
        results: msg.results,
        events: s.events.filter((e) => ids.has(e.callId)),
        scan: {},
        bars1s: tail(msg.bars1s, BARS_1S_CAP),
        bars15s: tail(resample(msg.bars1s, 15), BARS_15S_CAP),
        bars1m: tail(msg.bars1m, BARS_1M_CAP),
      };
    }
    case 'plan':
      return { ...s, plan: msg.plan, scan: {} };
    case 'health':
      return msg.healthy === s.healthy ? s : { ...s, healthy: msg.healthy };
    case 'bar': {
      const b = msg.bar;
      const last = s.bars1s.at(-1);
      if (last && b.t <= last.t) return s;
      return {
        ...s,
        bars1s: tail([...s.bars1s, b], BARS_1S_CAP),
        bars15s: foldBar(s.bars15s, b, 15, BARS_15S_CAP),
        bars1m: foldBar(s.bars1m, b, 60, BARS_1M_CAP),
      };
    }
    case 'window':
      return {
        ...s,
        windows: { ...s.windows, [msg.window.kind]: { window: msg.window, priceToBeat: msg.priceToBeat, priceToBeatEst: msg.priceToBeatEst } },
      };
    case 'scan':
      return { ...s, scan: { ...s.scan, [msg.kind]: msg } };
    case 'callout': {
      if (s.calls.some((c) => c.call.id === msg.call.id)) return s;
      const known = s.results.find((r) => r.id === msg.call.id)?.outcome ?? null;
      const calls = [...s.calls, { call: msg.call, public: msg.public, outcome: known }]
        .sort((a, b) => a.call.publishedSec - b.call.publishedSec);
      return { ...s, calls: tail(calls, CALLS_CAP) };
    }
    case 'event': {
      if (s.events.some((e) => e.callId === msg.callId && e.type === msg.type)) return s;
      return { ...s, events: tail([...s.events, { callId: msg.callId, type: msg.type, value: msg.value }], EVENTS_CAP) };
    }
    case 'result': {
      const i = s.calls.findIndex((c) => c.call.id === msg.callId);
      if (i < 0) return s;
      const c = { ...s.calls[i]!, outcome: msg.outcome };
      const calls = s.calls.with(i, c);
      const results = s.results.some((r) => r.id === msg.callId)
        ? s.results.map((r) => (r.id === msg.callId ? { ...r, outcome: msg.outcome } : r))
        : [summaryOf(c, msg.outcome), ...s.results].sort((a, b) => b.publishedSec - a.publishedSec).slice(0, RESULTS_CAP);
      return { ...s, calls, results };
    }
  }
}

/** One market's slice of the live state, as the dashboard reads it. */
export interface LiveView {
  plan: Plan | null;
  ready: boolean;
  healthy: boolean;
  window: MarketWindow | null;
  priceToBeat: number | null;
  priceToBeatEst: boolean;
  bars1m: Bar[];
  bars15s: Bar[];
  /** The call for this market's current window, if the socket may see it. */
  activeCall: CallState | null;
  /** Warnings and lock-in nudges for the active call. */
  events: LiveEvent[];
  calls: CallState[];
  results: ResultSummary[];
  scan: ScanMessage | null;
}

export function selectLive(s: LiveState, kind: MarketKind): LiveView {
  const w = s.windows[kind] ?? null;
  const slug = w?.window.slug;
  const activeCall = slug ? s.calls.find((c) => c.call.window.slug === slug) ?? null : null;
  return {
    plan: s.plan,
    ready: s.ready,
    healthy: s.healthy,
    window: w?.window ?? null,
    priceToBeat: w?.priceToBeat ?? null,
    priceToBeatEst: w?.priceToBeatEst ?? false,
    bars1m: s.bars1m,
    bars15s: s.bars15s,
    activeCall,
    events: activeCall ? s.events.filter((e) => e.callId === activeCall.call.id) : [],
    calls: s.calls,
    results: s.results,
    scan: s.scan[kind] ?? null,
  };
}

/** The signed-in user's Supabase access token, or null (anonymous: free feed). */
async function accessToken(): Promise<string | null> {
  const sb = createSupabaseBrowser();
  if (!sb) return null;
  const { data } = await sb.auth.getSession();
  return data.session?.access_token ?? null;
}

export interface LiveHook extends LiveView {
  status: LiveStatus;
  /** The gateway refused the sign-in token repeatedly; the tab fell back to the free feed. */
  authFailed: boolean;
  /** Ids of callouts that arrived live on this socket (not from a snapshot), newest last. */
  freshCallIds: string[];
}

/**
 * Connects to the engine's `/live` gateway, authenticates with the Supabase session, reconnects with
 * backoff, and keeps the live state for both markets. `kind` only picks the slice to return, so
 * switching markets never reconnects.
 */
export function useLive(kind: MarketKind, url: string): LiveHook {
  const [state, dispatch] = useReducer(reduceLive, initialLive);
  const [status, setStatus] = useState<LiveStatus>('connecting');
  const [authFailed, setAuthFailed] = useState(false);
  const [fresh, setFresh] = useState<string[]>([]);

  useEffect(() => {
    const conn = new LiveConnection({
      url,
      getToken: accessToken,
      onMessage: (msg) => {
        dispatch(msg);
        if (msg.t === 'callout') setFresh((f) => [...f.slice(-19), msg.call.id]);
      },
      onStatus: setStatus,
      onAuthFallback: () => setAuthFailed(true),
    });
    conn.start();
    return () => conn.stop();
  }, [url]);

  const view = useMemo(() => selectLive(state, kind), [state, kind]);
  return { ...view, status, authFailed, freshCallIds: fresh };
}
