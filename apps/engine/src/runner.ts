import type { EventEmitter } from 'node:events';
import {
  type Bar, type BookSnapshot, type DerivSnapshot, type EngineEvent, type Evaluation, type MarketKind,
  type MarketWindow, type ModelSpec, type PublishedCall, type Trade, type Venue, type WindowState,
  BarAggregator, ExchangeClock, HISTORY_1M_BARS, avgFill, buildContext, config, evaluate, initWindow, resample, stepWindow, twap60,
  warmupStatus, windowFor, withHistory1m, worthIt,
} from '@dexup/core';
import { loadModel } from '@dexup/core/node';
import type { BarRow, CalloutRow, EngineHeartbeat, insertHidden } from './db/repo.ts';
import type { ActiveCall, Bus, LiveMessage, SentEvent, WindowInfo } from './bus.ts';
import type { Health } from './feeds/health.ts';
import type { FeedHubEvents } from './feeds/hub.ts';
import type { ClobBooks } from './polymarket/clob.ts';
import type { MarketTokens } from './polymarket/gamma.ts';
import type { ChainlinkTwap } from './polymarket/rtds.ts';

/** ≥ 5 h of 1s bars: buildContext derives 300 1m bars from them. */
export const MAX_BARS = 18_000;
/** The kill switch is read from the database at most this often. */
export const KILL_SWITCH_EVERY_SEC = 5;
/** Feed health and the heartbeat are written to engine_state this often. */
export const STATE_EVERY_SEC = 5;
const KINDS: readonly MarketKind[] = ['5m', '15m'];

export type HiddenRow = Parameters<typeof insertHidden>[1];

/** The repo functions the runner uses, with the database already bound. */
export interface RunnerRepo {
  insertCallout(call: PublishedCall, isPublic: boolean): Promise<void>;
  setEntryFill(id: string, price: number, at: Date): Promise<boolean>;
  insertEvent(calloutId: string, type: 'WARNING' | 'LOCK_IN', at: Date, value: number): Promise<void>;
  insertHidden(row: HiddenRow): Promise<void>;
  upsertBars1s(bars: BarRow[]): Promise<void>;
  insertBar1m(bar: BarRow): Promise<void>;
  getKillSwitch(): Promise<boolean>;
  recentBars1s(sinceSec: number): Promise<BarRow[]>;
  /** Stored 1m bars (live minutes plus backfilled klines) with t >= sinceSec, oldest first. */
  recentBars1m(sinceSec: number): Promise<BarRow[]>;
  /** The call already on record for a window (id = slug), e.g. published before a restart. */
  calloutById(id: string): Promise<CalloutRow | null>;
  /** Warnings and lock-in nudges already recorded for a call. */
  calloutEvents(calloutId: string): Promise<{ type: 'WARNING' | 'LOCK_IN'; value: number; at: Date }[]>;
  /** engine_state `feed_health`: last message epoch ms per venue. */
  setFeedHealth(lastSeen: Record<Venue, number | null>): Promise<void>;
  /** engine_state `engine_heartbeat`. */
  setEngineHeartbeat(hb: EngineHeartbeat): Promise<void>;
}

export interface CalloutContext {
  market: MarketTokens;
  /** Outcome token of the called side. */
  tokenId: string;
}

/** Plug-in points for later tasks (scalps, push). Errors thrown here are logged, never propagated. */
export interface RunnerHooks {
  onCallout?(call: PublishedCall, ctx: CalloutContext): void;
  /** Only after the fill was stored. */
  onEntryFill?(callId: string, price: number): void;
  /**
   * A call on record was resumed after a restart (no new CALLOUT, no push). Fired once the
   * window's market is known; `entryFill` is the stored 10 s fill, if any.
   */
  onResume?(call: PublishedCall, ctx: CalloutContext, entryFill: number | null): void;
  onEvent?(callId: string, type: 'WARNING' | 'LOCK_IN', value: number): void;
  /** After every tick (shadow scalps step here). */
  onTick?(nowSec: number): void;
}

export interface RunnerDeps {
  /** Exchange feeds. Health marking is done by the hub itself (it knows which trades are live). */
  hub: EventEmitter<FeedHubEvents>;
  health: Pick<Health, 'healthy' | 'lastSeen'>;
  books: Pick<ClobBooks, 'track' | 'bestAsk' | 'bestBid' | 'asks'>;
  chainlink: Pick<ChainlinkTwap, 'valueAt'>;
  /** Resolves with the window's tokens once listed, or null if aborted / the window ended. */
  waitForMarket(window: MarketWindow, opts: { signal: AbortSignal }): Promise<MarketTokens | null>;
  repo: RunnerRepo;
  bus: Bus;
  /** PUBLIC_MODE: false (paper mode) records callouts as admin-only. */
  publicMode: boolean;
  model?: (kind: MarketKind) => ModelSpec;
  schedule?: (fn: () => void, ms: number) => void;
  nowMs?: () => number;
  /**
   * Exchange-time clock: bars close, and windows step, by exchange time estimated from trade
   * timestamps, never by the local wall clock (default: 750 ms grace).
   */
  clock?: ExchangeClock;
  /** Venues whose trades must not all be late (default: binance-fut, coinbase, as PRIMARY_VENUES). */
  primaryVenues?: readonly Venue[];
  log?: (msg: string) => void;
  hooks?: RunnerHooks;
}

/** Late trades are measured over this many ticks (seconds). */
export const LATE_WINDOW_SEC = 10;
/** More than this share of late trades in LATE_WINDOW_SEC marks the feeds unhealthy. */
export const MAX_LATE_RATIO = 0.2;
/** A primary venue counts as all-late only with at least this many trades in the window. */
const MIN_VENUE_TRADES = 5;

interface Slot {
  state: WindowState;
  market: MarketTokens | null;
  abort: AbortController;
  /** Latest price-to-beat estimate while WAITING (the state machine fixes it when scanning starts). */
  ptb: number | null;
  ptbEst: boolean;
  /** The window's call is on record (persisted now, or resumed from the DB). Gates its events. */
  published: boolean;
  /** Visibility of the call on record. */
  callPublic: boolean;
  /** Resumed from the DB after a restart: the stored entry fill. */
  resumed: { entryFill: number | null } | null;
  /** Events sent for the window's call (restored on resume), for snapshots. */
  events: SentEvent[];
}

const errMsg = (err: unknown): string => (err as Error)?.message ?? String(err);

const toRow = (b: Bar): BarRow => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, buyVol: b.buyVol, sellVol: b.sellVol });

/** Stored bars keep only OHLC and taker volume; the rest is zero. */
const fromRow = (r: BarRow): Bar => ({
  t: r.t, o: r.o, h: r.h, l: r.l, c: r.c, buyVol: r.buyVol, sellVol: r.sellVol,
  trades: 0, bigBuyVol: 0, bigSellVol: 0,
  venueDelta: { 'binance-fut': 0, 'binance-spot': 0, coinbase: 0, bybit: 0 },
});

/**
 * The 1 Hz engine loop: closes 1s bars, tracks each kind's window and market, evaluates, steps the
 * callout state machine, persists what it produced and publishes live messages. `tick` never throws.
 */
export class Runner {
  private readonly agg = new BarAggregator();
  private bars: Bar[] = [];
  private book: BookSnapshot | null = null;
  private deriv: DerivSnapshot | null = null;
  private readonly slots: Partial<Record<MarketKind, Slot>> = {};
  private lastHealthy: boolean | null = null;
  /** Fails closed: on until the first successful read. */
  private killSwitch = true;
  private killReadSec: number | null = null;
  private stateWriteSec: number | null = null;
  private readonly pending = new Set<Promise<void>>();

  private readonly publicMode: boolean;
  private readonly model: (kind: MarketKind) => ModelSpec;
  private readonly schedule: (fn: () => void, ms: number) => void;
  private readonly nowMs: () => number;
  private readonly log: (msg: string) => void;
  private readonly hooks: RunnerHooks;

  /** Calls of recently ended windows still waiting for their result, per kind (for snapshots). */
  private readonly ended: Record<MarketKind, ActiveCall[]> = { '5m': [], '15m': [] };
  private readonly onBus = (m: LiveMessage): void => {
    if (m.t !== 'result') return;
    for (const kind of KINDS) this.ended[kind] = this.ended[kind].filter((c) => c.call.id !== m.callId);
  };

  /**
   * Binance-futures-only 1s close series (flat bars, close only). The model is trained on futures
   * prices, so the estimated price to beat and distZ's last price come from here (§3, review ruling).
   */
  private futBars: Bar[] = [];
  /** Last futures trade price per open second, and the newest futures trade time. */
  private readonly futBySec = new Map<number, number>();
  private futLastMs = -Infinity;
  private futStaleLogged = false;
  /** This tick's futures series (null → stale, use the mixed bars). */
  private futRef: Bar[] | null = null;
  /** Stored closed 1m bars under the live 1m series (see loadHistory1m). */
  private hist1m: Bar[] = [];

  private readonly clock: ExchangeClock;
  private readonly primaryVenues: readonly Venue[];
  /** Trades and late trades per venue since the last tick, and the last LATE_WINDOW_SEC ticks. */
  private flowNow = new Map<Venue, { n: number; late: number }>();
  private flowRing: Map<Venue, { n: number; late: number }>[] = [];
  private lateTrouble = false;
  private lateRatio = 0;
  private offsetMs = 0;
  /** Bar-clock second of the last tick that stepped the windows. */
  private lastStepSec: number | null = null;
  private warmingLogged: boolean | null = null;

  private readonly onTrade = (t: Trade): void => {
    this.clock.observe(this.nowMs(), t.tsMs);
    const before = this.agg.lateCount;
    this.agg.add(t);
    const f = this.flowNow.get(t.venue) ?? { n: 0, late: 0 };
    f.n++;
    if (this.agg.lateCount > before) f.late++;
    this.flowNow.set(t.venue, f);
    if (t.venue !== 'binance-fut') return;
    this.futBySec.set(Math.floor(t.tsMs / 1000), t.price);
    this.futLastMs = Math.max(this.futLastMs, t.tsMs);
  };
  private readonly onBook = (b: BookSnapshot): void => void (this.book = b);
  private readonly onDeriv = (d: DerivSnapshot): void => void (this.deriv = d);

  constructor(private readonly deps: RunnerDeps) {
    this.publicMode = deps.publicMode;
    this.model = deps.model ?? loadModel;
    this.schedule = deps.schedule ?? ((fn, ms) => void setTimeout(fn, ms));
    this.nowMs = deps.nowMs ?? Date.now;
    this.clock = deps.clock ?? new ExchangeClock();
    this.primaryVenues = deps.primaryVenues ?? ['binance-fut', 'coinbase'];
    this.log = deps.log ?? ((m) => console.log(`[runner] ${m}`));
    this.hooks = deps.hooks ?? {};
    deps.hub.on('trade', this.onTrade);
    deps.hub.on('book', this.onBook);
    deps.hub.on('deriv', this.onDeriv);
    deps.bus.on('message', this.onBus);
  }

  /**
   * Loads the last MAX_BARS seconds of stored 1s bars, and the last 300 stored 1m bars, so a restart
   * doesn't blind the model. Returns the number of 1s bars.
   */
  async warmUp(nowSec: number): Promise<number> {
    await this.loadHistory1m(nowSec);
    try {
      const rows = await this.deps.repo.recentBars1s(nowSec - MAX_BARS);
      const bars = rows.filter((r) => r.t < nowSec).sort((a, b) => a.t - b.t).map(fromRow);
      if (this.bars.length === 0) this.bars = bars.slice(-MAX_BARS);
      this.log(`warm-up: ${this.bars.length} stored 1s bars`);
      return this.bars.length;
    } catch (err) {
      this.log(`warm-up failed: ${errMsg(err)}`);
      return 0;
    }
  }

  /**
   * (Re)loads the stored closed 1m bars (bars_1m, which the backfill fills from Binance futures
   * klines) under the live 1m series, so trend and momentum indicators work right after a start.
   * Call after each backfill run. Returns the number of minutes loaded; a failed read keeps the old set.
   */
  async loadHistory1m(nowSec: number): Promise<number> {
    try {
      const rows = await this.deps.repo.recentBars1m(nowSec - (HISTORY_1M_BARS + 1) * 60);
      this.hist1m = rows.filter((r) => r.t + 60 <= nowSec).sort((a, b) => a.t - b.t).map(fromRow);
      this.log(`warm-up: ${this.hist1m.length} stored 1m bars`);
      return this.hist1m.length;
    } catch (err) {
      this.log(`1m history load failed: ${errMsg(err)}`);
      return 0;
    }
  }

  /**
   * One engine step. `localSec` is the local wall-clock second of the tick; everything else runs on
   * the bar clock: the newest second whose trades should all have arrived by exchange time
   * (ExchangeClock: local time − measured offset − grace). Closing seconds by the local clock dropped
   * every trade on a PC 1.6 s ahead. Windows step on the same clock, so the model sees exactly the
   * seconds before nowSec (as in training) and Polymarket windows follow exchange time.
   */
  async tick(localSec: number): Promise<void> {
    const localMs = Math.max(localSec * 1000, this.nowMs());
    this.offsetMs = this.clock.offsetMs(localMs);
    const nowSec = this.clock.closableSec(localMs);
    try {
      this.closeBars(nowSec);
      this.futRef = this.futuresRef(nowSec);
      this.measureLate();
      const healthy = this.deps.health.healthy(this.nowMs()) && !this.lateTrouble;
      if (healthy !== this.lastHealthy) {
        this.lastHealthy = healthy;
        this.log(`feeds ${healthy ? 'healthy' : 'UNHEALTHY'}`);
        this.deps.bus.publish({ t: 'health', healthy });
      }
      await this.refreshKillSwitch(nowSec);
      const feedsHealthy = healthy && !this.killSwitch;
      this.writeEngineState(nowSec, feedsHealthy);
      // Offset jitter can map two ticks to one bar second: step the windows once per second.
      if (nowSec === this.lastStepSec) return;
      this.lastStepSec = nowSec;
      for (const kind of KINDS) {
        try {
          await this.stepKind(kind, nowSec, feedsHealthy);
        } catch (err) {
          this.log(`tick ${nowSec} ${kind}: ${errMsg(err)}`);
        }
      }
      this.hook('onTick', () => this.hooks.onTick?.(nowSec));
    } catch (err) {
      this.log(`tick ${nowSec}: ${errMsg(err)}`);
    }
  }

  /**
   * In-memory state for a gateway snapshot: current windows, the current calls and the unresolved
   * calls of the last two ended windows per kind (each with the events already sent), the last
   * 900 1s bars, the last 300 1m bars (the newest may still be forming) and feed health.
   */
  snapshotState(): { windows: WindowInfo[]; calls: ActiveCall[]; bars1s: Bar[]; bars1m: Bar[]; healthy: boolean } {
    const windows: WindowInfo[] = [];
    const calls: ActiveCall[] = [];
    for (const kind of KINDS) {
      const s = this.slots[kind];
      if (!s) continue;
      windows.push({ window: s.state.window, priceToBeat: s.state.priceToBeat ?? s.ptb, priceToBeatEst: s.ptbEst });
      if (s.state.call && s.published) calls.push({ call: s.state.call, public: s.callPublic, events: [...s.events] });
      calls.push(...this.recentEnded(kind, s.state.window));
    }
    const last = this.bars.at(-1);
    const recent = last ? this.since(Math.floor(last.t / 60) * 60 - 299 * 60) : [];
    const bars1m = last
      ? withHistory1m(this.hist1m, resample(recent, 60), recent[0]?.t ?? null, last.t + 1).slice(-HISTORY_1M_BARS)
      : this.hist1m.slice(-HISTORY_1M_BARS);
    const healthy = this.lastHealthy ?? this.deps.health.healthy(this.nowMs());
    return { windows, calls, bars1s: this.bars.slice(-900), bars1m, healthy };
  }

  /** Ended calls from the two windows before `current`; older ones are forgotten. */
  private recentEnded(kind: MarketKind, current: MarketWindow): ActiveCall[] {
    const len = current.end - current.start;
    this.ended[kind] = this.ended[kind].filter((c) => c.call.window.end >= current.start - len);
    return this.ended[kind].map((c) => ({ ...c, events: [...c.events] }));
  }

  /** Resolves once every background write and market lookup started so far has settled. */
  async flush(): Promise<void> {
    while (this.pending.size) await Promise.all([...this.pending]);
  }

  /** Detaches from the hub and aborts market lookups. */
  stop(): void {
    this.deps.hub.off('trade', this.onTrade);
    this.deps.hub.off('book', this.onBook);
    this.deps.hub.off('deriv', this.onDeriv);
    this.deps.bus.off('message', this.onBus);
    for (const s of Object.values(this.slots)) s?.abort.abort();
  }

  private closeBars(nowSec: number): void {
    const lastT = this.bars.at(-1)?.t ?? -Infinity;
    const closed = this.agg.closeUpTo(nowSec).filter((b) => b.t > lastT);
    this.closeFutures(nowSec);
    if (closed.length === 0) return;
    this.bars.push(...closed);
    if (this.bars.length > MAX_BARS + 600) this.bars = this.bars.slice(-MAX_BARS);
    const repo = this.deps.repo;
    this.track('upsertBars1s', () => repo.upsertBars1s(closed.map(toRow)));
    for (const b of closed) {
      this.deps.bus.publish({ t: 'bar', kind: '1s', bar: b });
      if (b.t % 60 === 59) {
        const minute = resample(this.since(b.t - 59), 60)[0];
        if (minute) this.track('insertBar1m', () => repo.insertBar1m(toRow(minute)));
      }
    }
  }

  /** Buffered bars with t >= fromSec (the buffer is sorted by t). */
  private since(fromSec: number, bars = this.bars): Bar[] {
    let i = bars.length;
    while (i > 0 && bars[i - 1]!.t >= fromSec) i--;
    return bars.slice(i);
  }

  /** Extends the futures-only series to nowSec − 1 (seconds without a futures trade repeat the last close). */
  private closeFutures(nowSec: number): void {
    let last = this.futBars.at(-1);
    let t = last ? last.t + 1 : Math.min(...this.futBySec.keys());
    for (; t < nowSec; t++) {
      const c = this.futBySec.get(t) ?? last?.c;
      this.futBySec.delete(t);
      if (c === undefined) continue;
      last = fromRow({ t, o: c, h: c, l: c, c, buyVol: 0, sellVol: 0 });
      this.futBars.push(last);
    }
    for (const k of this.futBySec.keys()) if (k < nowSec) this.futBySec.delete(k);
    if (this.futBars.length > 1200) this.futBars = this.futBars.slice(-900);
  }

  /** The futures-only series, or null (logged once per outage) when futures trades are stale. */
  private futuresRef(nowSec: number): Bar[] | null {
    const fresh = this.futBars.length > 0 && nowSec * 1000 - this.futLastMs <= config.staleFeedMs;
    if (fresh) {
      if (this.futStaleLogged) this.log('futures reference fresh again');
      this.futStaleLogged = false;
      return this.futBars;
    }
    if (!this.futStaleLogged) this.log('futures reference stale: price to beat (est.) and distZ use the mixed series');
    this.futStaleLogged = true;
    return null;
  }

  /**
   * Late trades over the last LATE_WINDOW_SEC ticks. Feeds are unhealthy while more than
   * MAX_LATE_RATIO of trades are late, or every trade of a primary venue is (the hub marks venues
   * healthy on receipt, so dropped trades would otherwise go unnoticed).
   */
  private measureLate(): void {
    this.flowRing.push(this.flowNow);
    this.flowNow = new Map();
    if (this.flowRing.length > LATE_WINDOW_SEC) this.flowRing.shift();
    let n = 0;
    let late = 0;
    const byVenue = new Map<Venue, { n: number; late: number }>();
    for (const m of this.flowRing) {
      for (const [v, f] of m) {
        n += f.n;
        late += f.late;
        const a = byVenue.get(v) ?? { n: 0, late: 0 };
        a.n += f.n;
        a.late += f.late;
        byVenue.set(v, a);
      }
    }
    this.lateRatio = n > 0 ? late / n : 0;
    const venueAllLate = this.primaryVenues.some((v) => {
      const a = byVenue.get(v);
      return a !== undefined && a.n >= MIN_VENUE_TRADES && a.late === a.n;
    });
    const trouble = this.lateRatio > MAX_LATE_RATIO || venueAllLate;
    if (trouble && !this.lateTrouble) {
      this.log(`dropping late trades: clock offset ~${Math.round(this.offsetMs)} ms (${Math.round(this.lateRatio * 100)}% late in ${LATE_WINDOW_SEC} s)`);
    } else if (!trouble && this.lateTrouble) this.log('late trades stopped');
    this.lateTrouble = trouble;
  }

  /** Every STATE_EVERY_SEC: feed health and the heartbeat to engine_state (for /admin and /status). */
  private writeEngineState(nowSec: number, healthy: boolean): void {
    if (this.stateWriteSec !== null && nowSec - this.stateWriteSec < STATE_EVERY_SEC) return;
    this.stateWriteSec = nowSec;
    const repo = this.deps.repo;
    const lastSeen = this.deps.health.lastSeen();
    const hb: EngineHeartbeat = {
      at: this.nowMs(), healthy, publicMode: this.publicMode,
      clockOffsetMs: Math.round(this.offsetMs), lateRatio: Math.round(this.lateRatio * 1000) / 1000,
    };
    this.track('setFeedHealth', () => repo.setFeedHealth(lastSeen));
    this.track('setEngineHeartbeat', () => repo.setEngineHeartbeat(hb));
  }

  private async refreshKillSwitch(nowSec: number): Promise<void> {
    if (this.killReadSec !== null && nowSec - this.killReadSec < KILL_SWITCH_EVERY_SEC) return;
    this.killReadSec = nowSec;
    try {
      const on = await this.deps.repo.getKillSwitch();
      if (on !== this.killSwitch) this.log(`kill switch ${on ? 'ON: no callouts' : 'off'}`);
      // (initially on: fails closed until this first successful read)
      this.killSwitch = on;
    } catch (err) {
      this.log(`db getKillSwitch failed (keeping ${this.killSwitch ? 'on' : 'off'}): ${errMsg(err)}`);
    }
  }

  private async stepKind(kind: MarketKind, nowSec: number, feedsHealthy: boolean): Promise<void> {
    const w = windowFor(kind, nowSec);
    let slot = this.slots[kind];
    if (!slot || slot.state.window.slug !== w.slug) slot = await this.rollover(kind, w);
    if (slot.state.phase === 'WAITING') this.updatePriceToBeat(slot, false);

    const ptb = slot.state.priceToBeat ?? slot.ptb;
    const spec = this.model(kind);
    let ev: Evaluation | null = null;
    let warming = false;
    if (ptb !== null && this.bars.length > 0) {
      const refClose = this.futRef?.at(-1)?.c;
      const ctx = buildContext({ nowSec, window: w, priceToBeat: ptb, bars1s: this.bars, book: this.book, deriv: this.deriv, refClose, bars1mHistory: this.hist1m,
      });
      ev = evaluate(ctx, spec);
      const warm = warmupStatus(ctx);
      warming = !warm.ready;
      if (warming !== this.warmingLogged) {
        this.warmingLogged = warming;
        this.log(warming ? `warming up, no calls yet: ${warm.missing.join(', ')}` : 'warm: calls enabled');
      }
    }
    // Until the context is like training, no new call: the state machine keeps scanning (an open
    // call still gets its warnings).
    const stepEval = warming && !slot.state.call ? null : ev;

    const m = slot.market;
    const books = this.deps.books;
    const askUp = m ? books.bestAsk(m.upTokenId) : null;
    const askDown = m ? books.bestAsk(m.downTokenId) : null;
    const called = slot.state.call;
    const bidCalled = m && called ? books.bestBid(called.direction === 'UP' ? m.upTokenId : m.downTokenId) : null;

    const { state, events } = stepWindow(
      slot.state,
      { nowSec, feedsHealthy, priceToBeat: ptb, eval: stepEval, askUp, askDown, bidCalled },
      spec.version,
    );
    slot.state = state;
    for (const e of events) await this.handle(e, slot, nowSec, askUp, askDown);

    if (ev) {
      this.deps.bus.publish({
        t: 'scan', kind, agree: ev.agree, total: ev.total, direction: ev.direction, grade: ev.grade, askUp, askDown,
        ...(warming ? { warming: true } : {}),
      });
    }
  }

  private async rollover(kind: MarketKind, w: MarketWindow): Promise<Slot> {
    const prev = this.slots[kind];
    prev?.abort.abort();
    // The ended window's call waits for its result; snapshots keep it until then (or two windows).
    if (prev?.state.call && prev.published) {
      this.ended[kind].push({ call: prev.state.call, public: prev.callPublic, events: prev.events });
      this.recentEnded(kind, w);
    }
    const slot: Slot = {
      state: initWindow(w), market: null, abort: new AbortController(), ptb: null, ptbEst: false,
      published: false, callPublic: false, resumed: null, events: [],
    };
    this.slots[kind] = slot;
    await this.resume(slot);
    const lookup = this.deps.waitForMarket(w, { signal: slot.abort.signal }).then(
      (market) => {
        if (!market || slot.abort.signal.aborted) return;
        slot.market = market;
        this.hook('books.track', () => this.retrack());
        const call = slot.state.call;
        if (slot.resumed && call) {
          const tokenId = call.direction === 'UP' ? market.upTokenId : market.downTokenId;
          this.hook('onResume', () => this.hooks.onResume?.(call, { market, tokenId }, slot.resumed!.entryFill));
        }
      },
      (err) => this.log(`market lookup ${w.slug}: ${errMsg(err)}`),
    );
    this.trackPromise(lookup);
    this.updatePriceToBeat(slot, true);
    return slot;
  }

  /**
   * If the window already has a call on record (a restart mid-window), continue it: CALLED with
   * that call, its price to beat and its warning/lock-in flags, so its events, scalps and snapshot
   * carry on and no second call is attempted. A failed lookup leaves the window fresh; a second
   * call would then fail on the primary key and never be shown.
   */
  private async resume(slot: Slot): Promise<void> {
    const w = slot.state.window;
    let row: CalloutRow | null;
    try {
      row = await this.deps.repo.calloutById(w.slug);
    } catch (err) {
      this.log(`db calloutById ${w.slug} failed: ${errMsg(err)}`);
      return;
    }
    if (!row) return;
    let sent: SentEvent[] = [];
    try {
      sent = (await this.deps.repo.calloutEvents(row.id))
        .map((e) => ({ type: e.type, value: e.value, ts: Math.floor(e.at.getTime() / 1000) }));
    } catch (err) {
      this.log(`db calloutEvents ${row.id} failed (may repeat an alert): ${errMsg(err)}`);
    }
    const call: PublishedCall = {
      id: row.id, window: w, publishedSec: Math.floor(row.publishedAt.getTime() / 1000),
      direction: row.direction as PublishedCall['direction'], grade: row.grade as PublishedCall['grade'],
      p: row.p, agree: row.agree, reasons: row.reasons, askAtPublish: row.askAtPublish, maxPrice: row.maxPrice,
      edge: row.edge, priceToBeat: row.priceToBeat, modelVersion: row.modelVersion, votes: row.votes,
    };
    slot.state = {
      ...slot.state, phase: 'CALLED', call, priceToBeat: row.priceToBeat,
      warned: sent.some((e) => e.type === 'WARNING'), lockedIn: sent.some((e) => e.type === 'LOCK_IN'),
    };
    slot.events = sent;
    slot.published = true;
    slot.callPublic = row.public;
    slot.resumed = { entryFill: row.entryFill };
    this.log(`resumed ${row.id} ${row.direction} ${row.grade} from the database`);
  }

  /** Tracks the outcome tokens of every current window whose market is known. */
  private retrack(): void {
    const ids: string[] = [];
    for (const kind of KINDS) {
      const m = this.slots[kind]?.market;
      if (m) ids.push(m.upTokenId, m.downTokenId);
    }
    this.deps.books.track(ids);
  }

  /**
   * Chainlink TWAP at the window start, else the Binance-futures twap60 (est.; the mixed series
   * while futures are stale); a resumed call keeps its recorded value. Publishes on change.
   */
  private updatePriceToBeat(slot: Slot, force: boolean): void {
    const start = slot.state.window.start;
    const chainlink = this.deps.chainlink.valueAt(start);
    const futTwap = this.futRef ? twap60(this.since(start - 60, this.futRef), start) : null;
    const value = slot.state.priceToBeat ?? chainlink ?? futTwap ?? twap60(this.since(start - 60), start);
    const est = chainlink === null;
    if (!force && value === slot.ptb && est === slot.ptbEst) return;
    slot.ptb = value;
    slot.ptbEst = est;
    this.deps.bus.publish({ t: 'window', window: slot.state.window, priceToBeat: value, priceToBeatEst: est });
  }

  private async handle(e: EngineEvent, slot: Slot, nowSec: number, askUp: number | null, askDown: number | null): Promise<void> {
    const repo = this.deps.repo;
    const at = new Date(nowSec * 1000);
    switch (e.type) {
      case 'CALLOUT':
        return this.publishCallout(e.call, slot);
      case 'HIDDEN': {
        const ask = e.eval.direction === 'UP' ? askUp : askDown;
        const row: HiddenRow = {
          kind: e.window.kind, slug: e.window.slug, at, direction: e.eval.direction, grade: e.eval.grade,
          p: e.eval.p, agree: e.eval.agree, edge: ask === null ? null : worthIt(e.eval.p, ask).edge, reason: e.reason,
        };
        this.track('insertHidden', () => repo.insertHidden(row));
        return;
      }
      case 'WARNING':
      case 'LOCK_IN': {
        if (!slot.published) return; // a call that is not on record has no alerts
        const value = e.type === 'WARNING' ? e.p : e.bid;
        this.track('insertEvent', () => repo.insertEvent(e.callId, e.type, at, value));
        slot.events.push({ type: e.type, value, ts: nowSec });
        this.deps.bus.publish({ t: 'event', callId: e.callId, type: e.type, value });
        this.hook('onEvent', () => this.hooks.onEvent?.(e.callId, e.type, value));
        return;
      }
      case 'NO_CALL':
      case 'CLOSED':
        return;
    }
  }

  /** Persist first: a call that is not on record is never shown. */
  private async publishCallout(call: PublishedCall, slot: Slot): Promise<void> {
    try {
      await this.deps.repo.insertCallout(call, this.publicMode);
    } catch (err) {
      this.log(`callout ${call.id} NOT published, db insertCallout failed: ${errMsg(err)}`);
      return;
    }
    this.log(`CALLOUT ${call.id} ${call.direction} ${call.grade} ask ${call.askAtPublish} public=${this.publicMode}`);
    slot.published = true;
    slot.callPublic = this.publicMode;
    this.deps.bus.publish({ t: 'callout', call, public: this.publicMode });
    const market = slot.market;
    if (!market) return; // unreachable: a call needs an ask, which needs the market
    const tokenId = call.direction === 'UP' ? market.upTokenId : market.downTokenId;
    this.hook('onCallout', () => this.hooks.onCallout?.(call, { market, tokenId }));
    this.schedule(() => this.trackPromise(this.recordEntry(call, tokenId)), config.entryDelaySec * 1000);
  }

  /** Average fill of a $entryStakeUsd buy from the book, entryDelaySec after publish. */
  private async recordEntry(call: PublishedCall, tokenId: string): Promise<void> {
    try {
      const fill = avgFill(this.deps.books.asks(tokenId), config.entryStakeUsd);
      if (!fill) {
        this.log(`WARNING entry fill ${call.id} not recorded: book too thin for $${config.entryStakeUsd} (no ROI for this call)`);
        return;
      }
      const at = new Date(this.nowMs());
      let stored = false;
      try {
        stored = await this.deps.repo.setEntryFill(call.id, fill.avgPrice, at);
      } catch (err) {
        this.log(`WARNING entry fill ${call.id} not recorded: db setEntryFill failed: ${errMsg(err)}`);
      }
      if (stored) this.hook('onEntryFill', () => this.hooks.onEntryFill?.(call.id, fill.avgPrice));
    } catch (err) {
      this.log(`WARNING entry fill ${call.id} not recorded: ${errMsg(err)}`);
    }
  }

  /** Runs a database write in the background; failures are logged. */
  private track(label: string, write: () => Promise<unknown>): Promise<void> {
    const p = (async () => {
      try {
        await write();
      } catch (err) {
        this.log(`db ${label} failed: ${errMsg(err)}`);
      }
    })();
    this.trackPromise(p);
    return p;
  }

  private trackPromise(p: Promise<void>): void {
    this.pending.add(p);
    void p.finally(() => this.pending.delete(p));
  }

  private hook(name: string, fn: () => void): void {
    try {
      fn();
    } catch (err) {
      this.log(`hook ${name} failed: ${errMsg(err)}`);
    }
  }
}
