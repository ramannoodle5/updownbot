import { resample, type Bar, type Direction, type MarketKind, type MarketWindow, type PublishedCall } from '@dexup/core';
import { useEffect, useMemo, useReducer, useState } from 'react';
import type { LiveMessage, Plan, ResultSummary, WindowInfo } from '../../../engine/src/bus.ts';
import { burstShown } from './burst';
import { LiveConnection, type GatewayMessage, type LiveStatus } from './liveSocket';
import { createSupabaseBrowser } from './supabase/client';

export type { LiveStatus } from './liveSocket';
export { backoffMs } from './liveSocket';

export type Outcome = ResultSummary['outcome'];
/** A scan, with the time this tab received it (epoch ms) so a stale Polymarket price can be hidden. */
export type ScanMessage = Extract<LiveMessage, { t: 'scan' }> & { receivedMs?: number };
/** A result, with the time this tab received it (epoch ms), so the panel can show it for a few seconds. */
export type ResultMessage = Extract<LiveMessage, { t: 'result' }> & { receivedMs?: number };
/** What the reducer takes: a gateway message (scans and results stamped on receipt). */
export type LiveAction = GatewayMessage | ScanMessage | ResultMessage;
/** The gateway's plan for this socket. `none`: no active subscription (the socket is then closed). */
export type LivePlan = Plan | 'none';

/** A callout the socket sent (live, subscribers and admins only), with its outcome once known. */
export interface CallState {
  call: PublishedCall;
  public: boolean;
  outcome: Outcome | null;
  /** When this tab received the outcome live (epoch ms); unset when it came with a snapshot. */
  outcomeMs?: number;
}

export interface LiveEvent {
  callId: string;
  /** LOCK_IN: near $1, hold. EXIT: sell now (the early exit fired). */
  type: 'LOCK_IN' | 'EXIT';
  /** The called side's bid then (0 = unknown). */
  value: number;
  /** When it was sent (unix s); unset from an older engine. */
  ts?: number;
}

/** Everything the gateway has told this tab, for both markets. */
export interface LiveState {
  /** Plan the gateway applied to this socket; null until it says. */
  plan: LivePlan | null;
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
  /** Every primary feed is fresh; null until the first snapshot says. */
  healthy: boolean | null;
}

export const BARS_1S_CAP = 900;
export const BARS_15S_CAP = 240;
export const BARS_1M_CAP = 360;
const CALLS_CAP = 60;
/** Settled results kept per market (the dashboard's "Recent" row shows 25). */
export const RESULTS_PER_MARKET = 25;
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
  healthy: null,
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
const sameEvent = (a: LiveEvent, b: LiveEvent) => a.callId === b.callId && a.type === b.type;

function addEvents(have: LiveEvent[], more: LiveEvent[]): LiveEvent[] {
  const out = [...have];
  for (const e of more) if (!out.some((x) => sameEvent(x, e))) out.push(e);
  return tail(out, EVENTS_CAP);
}

function addResult(results: ResultSummary[], r: ResultSummary): ResultSummary[] {
  const rest = results.filter((x) => x.id !== r.id);
  const count: Record<string, number> = {};
  return [r, ...rest]
    .sort((a, b) => b.publishedSec - a.publishedSec)
    .filter((x) => (count[x.kind] = (count[x.kind] ?? 0) + 1) <= RESULTS_PER_MARKET);
}

/**
 * Calls show Polymarket's official price to beat once it is out (about 45 s into the window): a call
 * made earlier recorded the estimate, but the market settles on the official number.
 */
function withOfficialStrike(calls: CallState[], windows: LiveState['windows']): CallState[] {
  let changed = false;
  const out = calls.map((c) => {
    const w = windows[c.call.window.kind];
    if (!w || w.window.slug !== c.call.window.slug || w.priceToBeatEst || w.priceToBeat === null || w.priceToBeat === c.call.priceToBeat) return c;
    changed = true;
    return { ...c, call: { ...c.call, priceToBeat: w.priceToBeat } };
  });
  return changed ? out : calls;
}

export function reduceLive(s: LiveState, msg: LiveAction): LiveState {
  switch (msg.t) {
    case 'snapshot': {
      const outcomes = new Map(msg.results.map((r) => [r.id, r.outcome]));
      const calls = msg.calls
        .map((c) => ({ call: c.call, public: c.public, outcome: outcomes.get(c.call.id) ?? null }))
        .sort((a, b) => a.call.publishedSec - b.call.publishedSec);
      const ids = new Set(calls.map((c) => c.call.id));
      const windows: LiveState['windows'] = {};
      for (const w of msg.windows) windows[w.window.kind] = w;
      // Events already sent for these calls, so banners survive a reload or reconnect.
      const sent = msg.calls.flatMap((c) => (c.events ?? []).map((e) => ({ callId: c.call.id, type: e.type, value: e.value, ts: e.ts })));
      return {
        ...s,
        ready: true,
        windows,
        calls: withOfficialStrike(calls, windows),
        results: msg.results,
        events: addEvents(s.events.filter((e) => ids.has(e.callId)), sent),
        scan: {},
        healthy: typeof msg.healthy === 'boolean' ? msg.healthy : s.healthy,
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
    case 'window': {
      const cur = s.windows[msg.window.kind];
      if (cur && msg.window.start < cur.window.start) return s; // late message for an old window
      const windows = { ...s.windows, [msg.window.kind]: { window: msg.window, priceToBeat: msg.priceToBeat, priceToBeatEst: msg.priceToBeatEst } };
      return { ...s, windows, calls: withOfficialStrike(s.calls, windows) };
    }
    case 'scan':
      return { ...s, scan: { ...s.scan, [msg.kind]: msg } };
    case 'callout': {
      if (s.calls.some((c) => c.call.id === msg.call.id)) return s;
      const known = s.results.find((r) => r.id === msg.call.id)?.outcome ?? null;
      const calls = [...s.calls, { call: msg.call, public: msg.public, outcome: known }]
        .sort((a, b) => a.call.publishedSec - b.call.publishedSec);
      return { ...s, calls: withOfficialStrike(tail(calls, CALLS_CAP), s.windows) };
    }
    case 'event': {
      const e = { callId: msg.callId, type: msg.type, value: msg.value, ts: msg.ts ?? Math.floor(Date.now() / 1000) };
      if (s.events.some((x) => sameEvent(x, e))) return s;
      return { ...s, events: addEvents(s.events, [e]) };
    }
    case 'result': {
      const i = s.calls.findIndex((c) => c.call.id === msg.callId);
      if (i < 0) {
        // A call this tab never saw (e.g. published before it connected): list it from its summary.
        if (!msg.summary) return s;
        const known = s.results.find((r) => r.id === msg.callId);
        if (known && known.outcome === msg.outcome) return s;
        return { ...s, results: addResult(s.results, { ...msg.summary, outcome: msg.outcome }) };
      }
      const receivedMs = 'receivedMs' in msg ? msg.receivedMs : undefined;
      const c: CallState = { ...s.calls[i]!, outcome: msg.outcome, ...(receivedMs !== undefined ? { outcomeMs: receivedMs } : {}) };
      const prev = s.results.find((r) => r.id === msg.callId);
      const row = msg.summary ?? (prev ? { ...prev, outcome: msg.outcome } : summaryOf(c, msg.outcome));
      return { ...s, calls: s.calls.with(i, c), results: addResult(s.results, { ...row, outcome: msg.outcome }) };
    }
  }
}

/** One market's slice of the live state, as the dashboard reads it. */
export interface LiveView {
  plan: LivePlan | null;
  ready: boolean;
  healthy: boolean | null;
  window: MarketWindow | null;
  priceToBeat: number | null;
  priceToBeatEst: boolean;
  /** The gateway's last 900 1s bars (live candles of every interval are folded from these). */
  bars1s: Bar[];
  bars1m: Bar[];
  bars15s: Bar[];
  /** The call for this market's current window, if the socket may see it. */
  activeCall: CallState | null;
  /** Warnings and lock-in nudges for the active call. */
  events: LiveEvent[];
  calls: CallState[];
  results: ResultSummary[];
  scan: ScanMessage | null;
  /** Direction of each market's call for its current window, if any (for the market tabs). */
  callByKind: Partial<Record<MarketKind, Direction>>;
}

/**
 * The view for one market. `minBurst` is the user's burst slider: 5m burst calls (and their
 * results) smaller than it are left out everywhere, as if the bot had not called them.
 */
export function selectLive(s: LiveState, kind: MarketKind, minBurst = 0): LiveView {
  const w = s.windows[kind] ?? null;
  const slug = w?.window.slug;
  const calls = minBurst > 0 ? s.calls.filter((c) => burstShown(c.call.burstZ, minBurst)) : s.calls;
  const results = minBurst > 0 ? s.results.filter((r) => burstShown(r.burstZ, minBurst)) : s.results;
  const activeCall = slug ? calls.find((c) => c.call.window.slug === slug) ?? null : null;
  return {
    plan: s.plan,
    ready: s.ready,
    healthy: s.healthy,
    window: w?.window ?? null,
    priceToBeat: w?.priceToBeat ?? null,
    priceToBeatEst: w?.priceToBeatEst ?? false,
    bars1s: s.bars1s,
    bars1m: s.bars1m,
    bars15s: s.bars15s,
    activeCall,
    events: activeCall ? s.events.filter((e) => e.callId === activeCall.call.id) : [],
    calls,
    results,
    scan: s.scan[kind] ?? null,
    callByKind: callByKind(s, calls),
  };
}

function callByKind(s: LiveState, calls: readonly CallState[]): Partial<Record<MarketKind, Direction>> {
  const out: Partial<Record<MarketKind, Direction>> = {};
  for (const [k, w] of Object.entries(s.windows) as [MarketKind, WindowInfo][]) {
    const c = calls.find((x) => x.call.window.slug === w.window.slug);
    if (c) out[k] = c.call.direction;
  }
  return out;
}

/** The signed-in user's Supabase access token, or null (the gateway refuses anonymous sockets unless LOCAL_VIEWER=admin). */
async function accessToken(): Promise<string | null> {
  const sb = createSupabaseBrowser();
  if (!sb) return null;
  const { data } = await sb.auth.getSession();
  return data.session?.access_token ?? null;
}

export interface LiveHook extends LiveView {
  status: LiveStatus;
  /** The gateway refused the sign-in token repeatedly (the tab keeps retrying it). */
  authFailed: boolean;
  /** Ids of callouts that arrived live on this socket (not from a snapshot), newest last. */
  freshCallIds: string[];
}

/**
 * Connects to the engine's `/live` gateway, authenticates with the Supabase session, reconnects with
 * backoff, and keeps the live state for both markets. `kind` only picks the slice to return, so
 * switching markets never reconnects.
 */
export function useLive(kind: MarketKind, url: string, minBurst = 0): LiveHook {
  const [state, dispatch] = useReducer(reduceLive, initialLive);
  const [status, setStatus] = useState<LiveStatus>('connecting');
  const [authFailed, setAuthFailed] = useState(false);
  const [fresh, setFresh] = useState<string[]>([]);

  useEffect(() => {
    const conn = new LiveConnection({
      url,
      getToken: accessToken,
      onMessage: (msg) => {
        dispatch(msg.t === 'scan' || msg.t === 'result' ? { ...msg, receivedMs: Date.now() } : msg);
        if (msg.t === 'callout') setFresh((f) => [...f.slice(-19), msg.call.id]);
      },
      onStatus: setStatus,
      onAuthFallback: setAuthFailed,
    });
    conn.start();
    return () => conn.stop();
  }, [url]);

  const view = useMemo(() => selectLive(state, kind, minBurst), [state, kind, minBurst]);
  return { ...view, status, authFailed, freshCallIds: fresh };
}
