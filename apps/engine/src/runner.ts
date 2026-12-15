import type { EventEmitter } from 'node:events';
import {
  type Bar, type BookSnapshot, type DerivSnapshot, type EngineEvent, type Evaluation, type MarketKind,
  type MarketWindow, type ModelSpec, type PublishedCall, type Trade, type Venue, type WindowState,
  type PriceSource, BarAggregator, ExchangeClock, HISTORY_1M_BARS, avgFill, buildContext, config, evaluate, initWindow, modelHistory1m,
  resample, stepWindow, takerFee, twap60, warmupStatus, windowFor, withHistory1m, worthIt, burstExit, burstMeasure,
  type Burst, type WarmupStatus,
} from '@dexup/core';
import { loadModel } from '@dexup/core/node';
import { DB_STATEMENT_TIMEOUT_MS } from './db/client.ts';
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
/**
 * A database read the tick awaits (kill switch, resume at rollover) gives up after this long, so a
 * hung database can't freeze the loop.
 */
export const DB_TIMEOUT_MS = 3000;
/**
 * insertCallout waits longer: at least the server's statement timeout plus a margin. A shorter
 * client timeout could give up on an insert that then commits, leaving a saved call that was never
 * shown. With the server cancelling at 5 s, an insert has settled one way or the other by 7 s.
 */
export const INSERT_TIMEOUT_MS = DB_STATEMENT_TIMEOUT_MS + 2000;
const KINDS: readonly MarketKind[] = ['5m', '15m'];

export type HiddenRow = Parameters<typeof insertHidden>[1];

/** The repo functions the runner uses, with the database already bound. */
export interface RunnerRepo {
  insertCallout(call: PublishedCall, isPublic: boolean): Promise<void>;
  setEntryFill(id: string, price: number, at: Date): Promise<boolean>;
  insertEvent(calloutId: string, type: 'LOCK_IN' | 'EXIT', at: Date, value: number): Promise<void>;
  insertHidden(row: HiddenRow): Promise<void>;
  upsertBars1s(bars: BarRow[]): Promise<void>;
  insertBar1m(bar: BarRow): Promise<void>;
  getKillSwitch(): Promise<boolean>;
  recentBars1s(sinceSec: number): Promise<BarRow[]>;
  /** Stored 1m bars (live minutes plus backfilled klines) with t >= sinceSec, oldest first. */
  recentBars1m(sinceSec: number): Promise<BarRow[]>;
  /**
   * Minute ranges [fromSec, toSec] filled from Coinbase candles (engine_state `bars_1m_sources`).
   * Optional: those rows are also recognizable by their missing taker split.
   */
  coinbaseMinuteRanges?(): Promise<[number, number][]>;
  /** The call already on record for a window (id = slug), e.g. published before a restart. */
  calloutById(id: string): Promise<CalloutRow | null>;
  /** Warnings and lock-in nudges already recorded for a call. */
  calloutEvents(calloutId: string): Promise<{ type: 'WARNING' | 'LOCK_IN' | 'EXIT'; value: number; at: Date }[]>;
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
  onEvent?(callId: string, type: 'LOCK_IN' | 'EXIT', value: number): void;
  /** After every tick (shadow scalps step here). */
  onTick?(nowSec: number): void;
}

export interface RunnerDeps {
  /** Exchange feeds. Health marking is done by the hub itself (it knows which trades are live). */
  hub: EventEmitter<FeedHubEvents>;
  health: Pick<Health, 'healthy' | 'lastSeen'>;
  books: Pick<ClobBooks, 'track' | 'bestAsk' | 'bestBid' | 'asks'>;
  /**
   * The official price to beat at a window start (Polymarket's Chainlink TWAP), or null until known.
   * main.ts gives the Chainlink stream if it ever has one, else Polymarket's published value.
   */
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
  /** Default DB_TIMEOUT_MS. */
  dbTimeoutMs?: number;
  /** Default INSERT_TIMEOUT_MS. */
  insertTimeoutMs?: number;
}

/** Late trades are measured over this many ticks (seconds). */
export const LATE_WINDOW_SEC = 10;
/** More than this share of late trades in LATE_WINDOW_SEC marks the feeds unhealthy. */
export const MAX_LATE_RATIO = 0.2;
/** A primary venue counts as all-late only with at least this many trades in the window. */
const MIN_VENUE_TRADES = 5;
/** While warming, progress is logged at most this often (the first line and the completion are immediate). */
export const WARMUP_LOG_EVERY_SEC = 300;
/** Exchange-time grace before a bar second closes (main.ts builds its ExchangeClock with it). */
export const BAR_GRACE_MS = 750;
/** A measured gap between the exchange estimate and the official price to beat above this ($) is ignored as bad data. */
export const MAX_STRIKE_GAP = 200;

/**
 * Local ms from `nowMs` until the next bar second becomes closable on an ExchangeClock with this
 * offset and grace (local − offset − grace crosses a whole second), plus `marginMs` so the timer
 * fires just after it. main.ts steps each bar second once, so an early or repeated fire is harmless.
 */
export function msToNextBarSecond(nowMs: number, offsetMs: number, graceMs = BAR_GRACE_MS, marginMs = 10): number {
  const mod = (x: number) => ((x % 1000) + 1000) % 1000;
  return mod(Math.round(offsetMs) + graceMs - nowMs) + marginMs;
}

interface Slot {
  state: WindowState;
  market: MarketTokens | null;
  abort: AbortController;
  /**
   * Displayed price to beat: the official one once known, else the recorded call's, else the
   * exchange estimate corrected by the last measured gap. Never a model input.
   */
  ptb: number | null;
  /** The official price to beat has been compared with this window's exchange estimate. */
  gapMeasured: boolean;
  /** 5m burst rule: measured once at its second (undefined until then; null = no burst). */
  burst?: Burst | null;
  /** Burst rule: the last exit mark (seconds into the window) already checked. */
  exitChecked?: number;
  ptbEst: boolean;
  /**
   * The model's strike: twap60 of the (futures-priced) 1s bars at the window start, as in training.
   * Fixed once known; independent of Chainlink.
   */
  modelStrike: number | null;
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

/** Rejects with "timed out after N ms" unless `p` settles first. The timer never keeps the process up. */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
    timer.unref?.();
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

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
  /**
   * 1s bars priced from Binance-futures trades while futures are fresh (exchange time), as in
   * training; all-venue prices while they are stale. Volume and flow come from every venue.
   */
  private readonly agg = new BarAggregator({
    priceVenue: 'binance-fut',
    onPriceSource: (source, t) => this.onPriceSource(source, t),
  });
  private priceSources = 0;
  private bars: Bar[] = [];
  private book: BookSnapshot | null = null;
  private deriv: DerivSnapshot | null = null;
  private readonly slots: Partial<Record<MarketKind, Slot>> = {};
  private lastHealthy: boolean | null = null;
  /** Fails closed: on until the first successful read. */
  private killSwitch = true;
  /** Exchange estimate minus official price to beat, from the latest window that had both ($). */
  private strikeGap = 0;
  private killReadSec: number | null = null;
  private stateWriteSec: number | null = null;
  private readonly pending = new Set<Promise<void>>();

  private readonly publicMode: boolean;
  private readonly model: (kind: MarketKind) => ModelSpec;
  private readonly schedule: (fn: () => void, ms: number) => void;
  private readonly nowMs: () => number;
  private readonly log: (msg: string) => void;
  private readonly hooks: RunnerHooks;
  private readonly dbTimeoutMs: number;
  private readonly insertTimeoutMs: number;
  /** Local epoch ms at which the last tick finished (null before the first). /healthz reads it. */
  private lastTickDoneMs: number | null = null;

  /** Calls of recently ended windows still waiting for their result, per kind (for snapshots). */
  private readonly ended: Record<MarketKind, ActiveCall[]> = { '5m': [], '15m': [] };
  private readonly onBus = (m: LiveMessage): void => {
    if (m.t !== 'result') return;
    for (const kind of KINDS) this.ended[kind] = this.ended[kind].filter((c) => c.call.id !== m.callId);
  };

  /** Stored closed 1m bars under the live 1m series, for the chart (see loadHistory1m). */
  private hist1m: Bar[] = [];
  /** The subset the model may see: futures and engine minutes, newest contiguous run (modelHistory1m). */
  private hist1mModel: Bar[] = [];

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
  /** Warm-up logging: the last progress line (bar-clock second), and whether completion was logged. */
  private warmLogSec: number | null = null;
  private warmState: 'warming' | 'warm' | null = null;
  private warmCompleteLogged = false;
  private warmLoggedSinceWarm = false;

  private readonly onTrade = (t: Trade): void => {
    const before = this.agg.lateCount;
    this.agg.add(t);
    // A replay (Coinbase snapshot on reconnect) is history: its seconds are usually closed, so it is
    // neither a clock sample nor late flow (it is still deduped against the live prints).
    if (t.replay) return;
    this.clock.observe(this.nowMs(), t.tsMs);
    const f = this.flowNow.get(t.venue) ?? { n: 0, late: 0 };
    f.n++;
    if (this.agg.lateCount > before) f.late++;
    this.flowNow.set(t.venue, f);
  };
  private readonly onBook = (b: BookSnapshot): void => void (this.book = b);
  private readonly onDeriv = (d: DerivSnapshot): void => void (this.deriv = d);

  constructor(private readonly deps: RunnerDeps) {
    this.publicMode = deps.publicMode;
    this.model = deps.model ?? loadModel;
    this.schedule = deps.schedule ?? ((fn, ms) => void setTimeout(fn, ms));
    this.nowMs = deps.nowMs ?? Date.now;
    this.clock = deps.clock ?? new ExchangeClock({ graceMs: BAR_GRACE_MS });
    this.primaryVenues = deps.primaryVenues ?? ['binance-fut', 'coinbase'];
    this.log = deps.log ?? ((m) => console.log(`[runner] ${m}`));
    this.hooks = deps.hooks ?? {};
    this.dbTimeoutMs = deps.dbTimeoutMs ?? DB_TIMEOUT_MS;
    this.insertTimeoutMs = deps.insertTimeoutMs ?? INSERT_TIMEOUT_MS;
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
      // Coinbase-filled minutes (USD prices, no taker split: stored with buyVol = sellVol = 0) stay chart-only.
      const ranges = (await this.deps.repo.coinbaseMinuteRanges?.().catch(() => [])) ?? [];
      const fromCoinbase = (t: number) => ranges.some(([from, to]) => t >= from && t <= to);
      this.hist1mModel = modelHistory1m(this.hist1m, fromCoinbase);
      this.log(`warm-up: ${this.hist1m.length} stored 1m bars (${this.hist1mModel.length} for the model)`);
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
    } finally {
      this.lastTickDoneMs = this.nowMs();
    }
  }

  /** Local epoch ms at which the last tick finished, or null before the first (for /healthz). */
  get lastTickMs(): number | null {
    return this.lastTickDoneMs;
  }

  /** A repo read or write the tick awaits, bounded by dbTimeoutMs. */
  private db<T>(fn: () => Promise<T>, timeoutMs = this.dbTimeoutMs): Promise<T> {
    return withTimeout(fn(), timeoutMs);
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
      windows.push({ window: s.state.window, priceToBeat: s.ptb, priceToBeatEst: s.ptbEst });
      if (s.state.call && s.published) calls.push({ call: s.state.call, public: s.callPublic, events: [...s.events] });
      calls.push(...this.recentEnded(kind, s.state.window));
    }
    const last = this.bars.at(-1);
    const recent = last ? this.since(Math.floor(last.t / 60) * 60 - 299 * 60) : [];
    const bars1m = last ? withHistory1m(this.hist1m, recent, last.t + 1).slice(-HISTORY_1M_BARS) : this.hist1m.slice(-HISTORY_1M_BARS);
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
    if (closed.length === 0) return;
    this.bars.push(...closed);
    if (this.bars.length > MAX_BARS + 600) this.bars = this.bars.slice(-MAX_BARS);
    const repo = this.deps.repo;
    this.track('upsertBars1s', () => repo.upsertBars1s(closed.map(toRow)));
    for (const b of closed) {
      this.deps.bus.publish({ t: 'bar', kind: '1s', bar: b });
      if (b.t % 60 === 59) {
        // Only a minute all 60 seconds of which are buffered: a partial one (a start mid-minute, a
        // hole after a restart) would be stored for good (insert-if-absent never repairs it). A tick
        // can close several seconds, so the bars after this minute are left out.
        const secs = this.since(b.t - 59).filter((x) => x.t <= b.t);
        const minute = secs.length === 60 && secs[0]!.t === b.t - 59 ? resample(secs, 60)[0] : undefined;
        if (minute) this.track('insertBar1m', () => repo.insertBar1m(toRow(minute)));
      }
    }
  }

  /** Buffered bars with t >= fromSec (the buffer is sorted by t). */
  private since(fromSec: number): Bar[] {
    let i = this.bars.length;
    while (i > 0 && this.bars[i - 1]!.t >= fromSec) i--;
    return this.bars.slice(i);
  }

  /** Logs where bar prices come from, once per change (exchange-time freshness; see BarAggregator). */
  private onPriceSource(source: PriceSource, t: number): void {
    const n = this.priceSources++;
    if (source === 'all') this.log(`bar prices: futures stale since ${t}, using all venues`);
    else this.log(`bar prices: Binance futures${n > 0 ? ' again' : ''}`);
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
      const on = await this.db(() => this.deps.repo.getKillSwitch());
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
    slot.modelStrike ??= twap60(this.since(w.start - 60), w.start);
    this.updatePriceToBeat(slot, false);

    const ptb = slot.state.priceToBeat ?? slot.ptb;
    const spec = this.model(kind);
    let ev: Evaluation | null = null;
    let warm: WarmupStatus | null = null;
    if (ptb !== null && slot.modelStrike !== null && this.bars.length > 0) {
      const ctx = buildContext({
        nowSec, window: w, modelStrike: slot.modelStrike, bars1s: this.bars, book: this.book, deriv: this.deriv,
        bars1mHistory: this.hist1mModel,
      });
      ev = evaluate(ctx, spec);
      warm = warmupStatus(ctx);
      this.logWarmup(warm, nowSec);
    }
    const warming = warm !== null && !warm.ready;
    // Until the context is like training, the model's read is not used: no new call, and no warning
    // on an open call (a resumed call still gets its lock-in, which needs no model).
    const stepEval = warming ? null : ev;

    const m = slot.market;
    const books = this.deps.books;
    const askUp = m ? books.bestAsk(m.upTokenId) : null;
    const askDown = m ? books.bestAsk(m.downTokenId) : null;
    const called = slot.state.call;
    const bidCalled = m && called ? books.bestBid(called.direction === 'UP' ? m.upTokenId : m.downTokenId) : null;

    // The burst is measured once, at the rule's second (as in the backtest), never later.
    const rule = config.callRules[kind];
    // Measured on the bar of second start + atSec (the backtest's close at 0:30), once it exists.
    const at = w.start + (rule !== 'grades' && rule.type === 'burst' ? rule.atSec : 0);
    if (rule !== 'grades' && rule.type === 'burst' && slot.burst === undefined && (this.bars.at(-1)?.t ?? -Infinity) >= at) {
      const b = nowSec - w.start <= rule.atSec + rule.lateSec ? burstMeasure(this.bars, rule.sigmaMinutes, at) : null;
      const z = b?.z ?? null;
      slot.burst = b !== null && Math.abs(b.z) >= rule.minZ ? { direction: b.z > 0 ? 'UP' : 'DOWN', z: b.z, sigma: b.sigma } : null;
      this.log(`burst ${w.slug}: ${z === null ? 'not measured (short history or late)' : `${z.toFixed(2)} normal minutes${slot.burst ? `: ${slot.burst.direction} call` : ', no call'}`}`);
    }

    // Early exit (SELL): at each exit mark, once its bar exists and only on time (as measured), check
    // whether Bitcoin's last minute ran exitZ normal minutes against the call.
    let exitSignal = false;
    if (rule !== 'grades' && rule.type === 'burst' && rule.exitZ !== null && slot.burst && slot.state.phase === 'CALLED' && !slot.state.exited) {
      const newest = this.bars.at(-1)?.t ?? -Infinity;
      for (const mark of rule.exitMarksSec) {
        if (mark <= (slot.exitChecked ?? 0) || newest < w.start + mark) continue;
        slot.exitChecked = mark;
        if (nowSec - (w.start + mark) > rule.lateSec) continue; // late (a feed gap): not measured
        const fired = burstExit(this.bars, slot.burst, rule.exitZ, w.start + mark);
        this.log(`exit check ${w.slug} at ${mark}s: ${fired === null ? 'not measured' : fired ? 'SELL' : 'hold'}`);
        if (fired) {
          exitSignal = true;
          break;
        }
      }
    }

    const { state, events } = stepWindow(
      slot.state,
      { nowSec, feedsHealthy, priceToBeat: ptb, eval: stepEval, askUp, askDown, bidCalled, burst: slot.burst ?? null, exitSignal },
      spec.version,
    );
    slot.state = state;
    for (const e of events) await this.handle(e, slot, nowSec, askUp, askDown);

    if (ev) {
      this.deps.bus.publish({
        t: 'scan', kind, agree: ev.agree, total: ev.total, direction: ev.direction, grade: ev.grade, askUp, askDown,
        p: ev.p, pUp: ev.pUp,
        ...(warming ? { warming: true, warmup: { ...warm!.progress } } : {}),
      });
    }
  }

  /**
   * Warm-up log lines (shared by both markets, which see the same bars): what is still short at
   * most every WARMUP_LOG_EVERY_SEC, "warm-up complete: calls enabled" once, and a line if the gate
   * closes again later (e.g. a feed gap leaves too few traded seconds).
   */
  private logWarmup(warm: WarmupStatus, nowSec: number): void {
    if (warm.ready) {
      if (this.warmState === 'warm') return;
      this.warmState = 'warm';
      if (!this.warmCompleteLogged) this.log('warm-up complete: calls enabled');
      else if (this.warmLoggedSinceWarm) this.log('warm again: calls enabled');
      this.warmCompleteLogged = true;
      this.warmLoggedSinceWarm = false;
      return;
    }
    this.warmState = 'warming';
    // Throttled even when the gate flaps around a threshold.
    if (this.warmLogSec !== null && nowSec - this.warmLogSec < WARMUP_LOG_EVERY_SEC) return;
    this.warmLogSec = nowSec;
    this.warmLoggedSinceWarm = true;
    const p = warm.progress;
    const what = `traded 1s bars ${p.bars1s}/${p.need1s}, model 1m bars ${p.bars1m}/${p.need1m}; short: ${warm.missing.join(', ')}`;
    this.log(this.warmCompleteLogged ? `warming up again, no calls: ${what}` : `warming up, no calls yet: ${what}`);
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
      state: initWindow(w), market: null, abort: new AbortController(), ptb: null, ptbEst: false, gapMeasured: false, modelStrike: null,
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
      row = await this.db(() => this.deps.repo.calloutById(w.slug));
    } catch (err) {
      this.log(`db calloutById ${w.slug} failed: ${errMsg(err)}`);
      return;
    }
    if (!row) return;
    let sent: SentEvent[] = [];
    try {
      // Old WARNING rows are history only: the warning is no longer sent or shown.
      sent = (await this.db(() => this.deps.repo.calloutEvents(row.id)))
        .flatMap((e) => (e.type === 'LOCK_IN' || e.type === 'EXIT' ? [{ type: e.type, value: e.value, ts: Math.floor(e.at.getTime() / 1000) }] : []));
    } catch (err) {
      this.log(`db calloutEvents ${row.id} failed (may repeat an alert): ${errMsg(err)}`);
    }
    const call: PublishedCall = {
      id: row.id, window: w, publishedSec: Math.floor(row.publishedAt.getTime() / 1000),
      direction: row.direction as PublishedCall['direction'], grade: row.grade as PublishedCall['grade'],
      p: row.p, agree: row.agree, reasons: row.reasons, askAtPublish: row.askAtPublish, maxPrice: row.maxPrice,
      edge: row.edge, priceToBeat: row.priceToBeat, modelVersion: row.modelVersion, votes: row.votes,
      burstZ: row.burstZ ?? null,
    };
    slot.state = {
      ...slot.state, phase: 'CALLED', call, priceToBeat: row.priceToBeat,
      lockedIn: sent.some((e) => e.type === 'LOCK_IN'),
      exited: sent.some((e) => e.type === 'EXIT'),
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
   * The displayed price to beat, republished on change:
   * 1. the official one (Polymarket's Chainlink TWAP at the window start, published ~45 s in);
   * 2. else the recorded call's (a call made before the official value was out keeps its own);
   * 3. else the exchange twap60 at the start minus the last measured gap between it and the
   *    official value ("est."). Exchange bars are futures-priced, which runs about $15 above
   *    Chainlink; the gap is re-measured every window once the official value appears.
   * The call itself records whatever was shown when it was made. The model's strike is separate
   * (Slot.modelStrike, the raw exchange twap60 the model was trained on).
   */
  private updatePriceToBeat(slot: Slot, force: boolean): void {
    const start = slot.state.window.start;
    const official = this.deps.chainlink.valueAt(start);
    const raw = slot.modelStrike ?? twap60(this.since(start - 60), start);
    if (official !== null && raw !== null && !slot.gapMeasured) {
      slot.gapMeasured = true;
      const gap = raw - official;
      if (Math.abs(gap) < MAX_STRIKE_GAP) {
        this.strikeGap = gap;
        this.log(`price to beat ${slot.state.window.slug}: official ${official.toFixed(2)}, exchange ${raw.toFixed(2)} (gap ${gap.toFixed(2)})`);
      } else {
        this.log(`price to beat ${slot.state.window.slug}: official ${official.toFixed(2)} vs exchange ${raw.toFixed(2)}: gap too large, not used`);
      }
    }
    const value = official ?? slot.state.priceToBeat ?? (raw === null ? null : raw - this.strikeGap);
    const est = official === null;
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
          p: e.eval.p, agree: e.eval.agree, edge: ask === null ? null : worthIt(e.eval.p, ask, takerFee, e.window.kind).edge, reason: e.reason,
        };
        this.track('insertHidden', () => repo.insertHidden(row));
        return;
      }
      case 'LOCK_IN':
      case 'EXIT': {
        if (!slot.published) return; // a call that is not on record has no alerts
        // EXIT without a readable bid: the other side's ask implies it (0 = unknown, shown without a price).
        const other = slot.state.call?.direction === 'UP' ? askDown : askUp;
        const value = e.bid ?? (other === null ? 0 : Math.max(0.01, Math.round((1 - other) * 100) / 100));
        if (e.type === 'EXIT') this.log(`SELL ${e.callId} at ${value}`);
        this.track('insertEvent', () => repo.insertEvent(e.callId, e.type, at, value));
        slot.events.push({ type: e.type, value, ts: nowSec });
        this.deps.bus.publish({ t: 'event', callId: e.callId, type: e.type, value, ts: nowSec });
        this.hook('onEvent', () => this.hooks.onEvent?.(e.callId, e.type, value));
        return;
      }
      case 'NO_CALL':
      case 'CLOSED':
        return;
    }
  }

  /**
   * Persist first: a call that is not on record is never shown. A timed-out insert counts as failed;
   * the timeout outlasts the server's statement timeout, so the insert cannot commit after we give up
   * (a hung connection could still, in which case the call is on record but never shown: the safe side).
   */
  private async publishCallout(call: PublishedCall, slot: Slot): Promise<void> {
    try {
      await this.db(() => this.deps.repo.insertCallout(call, this.publicMode), this.insertTimeoutMs);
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
