import type { EventEmitter } from 'node:events';
import {
  type Bar, type BookSnapshot, type DerivSnapshot, type EngineEvent, type Evaluation, type MarketKind,
  type MarketWindow, type ModelSpec, type PublishedCall, type Trade, type WindowState,
  BarAggregator, avgFill, buildContext, config, evaluate, initWindow, resample, stepWindow, twap60, windowFor, worthIt,
} from '@dexup/core';
import { loadModel } from '@dexup/core/node';
import type { BarRow, insertHidden } from './db/repo.ts';
import type { ActiveCall, Bus, WindowInfo } from './bus.ts';
import type { FeedHubEvents } from './feeds/hub.ts';
import type { ClobBooks } from './polymarket/clob.ts';
import type { MarketTokens } from './polymarket/gamma.ts';
import type { ChainlinkTwap } from './polymarket/rtds.ts';

/** ≥ 5 h of 1s bars: buildContext derives 300 1m bars from them. */
export const MAX_BARS = 18_000;
/** The kill switch is read from the database at most this often. */
export const KILL_SWITCH_EVERY_SEC = 5;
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
}

export interface CalloutContext {
  market: MarketTokens;
  /** Outcome token of the called side. */
  tokenId: string;
}

/** Plug-in points for later tasks (scalps, push). Errors thrown here are logged, never propagated. */
export interface RunnerHooks {
  onCallout?(call: PublishedCall, ctx: CalloutContext): void;
  onEntryFill?(callId: string, price: number): void;
  onEvent?(callId: string, type: 'WARNING' | 'LOCK_IN', value: number): void;
  /** After every tick (shadow scalps step here). */
  onTick?(nowSec: number): void;
}

export interface RunnerDeps {
  /** Exchange feeds. Health marking is done by the hub itself (it knows which trades are live). */
  hub: EventEmitter<FeedHubEvents>;
  health: { healthy(nowMs: number): boolean };
  books: Pick<ClobBooks, 'track' | 'bestAsk' | 'bestBid' | 'asks'>;
  chainlink: Pick<ChainlinkTwap, 'valueAt'>;
  /** Resolves with the window's tokens once listed, or null if aborted / the window ended. */
  waitForMarket(window: MarketWindow, opts: { signal: AbortSignal }): Promise<MarketTokens | null>;
  repo: RunnerRepo;
  bus: Bus;
  /** Raw PUBLIC_MODE env value: only 'true' makes callouts public. */
  publicMode?: string;
  model?: (kind: MarketKind) => ModelSpec;
  schedule?: (fn: () => void, ms: number) => void;
  nowMs?: () => number;
  log?: (msg: string) => void;
  hooks?: RunnerHooks;
}

interface Slot {
  state: WindowState;
  market: MarketTokens | null;
  abort: AbortController;
  /** Latest price-to-beat estimate while WAITING (the state machine fixes it when scanning starts). */
  ptb: number | null;
  ptbEst: boolean;
  /** The window's call was persisted and shown. */
  published: boolean;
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
  private killSwitch = false;
  private killReadSec: number | null = null;
  private readonly pending = new Set<Promise<void>>();

  private readonly publicMode: boolean;
  private readonly model: (kind: MarketKind) => ModelSpec;
  private readonly schedule: (fn: () => void, ms: number) => void;
  private readonly nowMs: () => number;
  private readonly log: (msg: string) => void;
  private readonly hooks: RunnerHooks;

  private readonly onTrade = (t: Trade): void => this.agg.add(t);
  private readonly onBook = (b: BookSnapshot): void => void (this.book = b);
  private readonly onDeriv = (d: DerivSnapshot): void => void (this.deriv = d);

  constructor(private readonly deps: RunnerDeps) {
    this.publicMode = deps.publicMode === 'true';
    this.model = deps.model ?? loadModel;
    this.schedule = deps.schedule ?? ((fn, ms) => void setTimeout(fn, ms));
    this.nowMs = deps.nowMs ?? Date.now;
    this.log = deps.log ?? ((m) => console.log(`[runner] ${m}`));
    this.hooks = deps.hooks ?? {};
    deps.hub.on('trade', this.onTrade);
    deps.hub.on('book', this.onBook);
    deps.hub.on('deriv', this.onDeriv);
  }

  /** Loads the last MAX_BARS seconds of stored 1s bars so a restart doesn't blind the model. */
  async warmUp(nowSec: number): Promise<number> {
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

  async tick(nowSec: number): Promise<void> {
    try {
      this.closeBars(nowSec);
      const healthy = this.deps.health.healthy(this.nowMs());
      if (healthy !== this.lastHealthy) {
        this.lastHealthy = healthy;
        this.log(`feeds ${healthy ? 'healthy' : 'UNHEALTHY'}`);
        this.deps.bus.publish({ t: 'health', healthy });
      }
      await this.refreshKillSwitch(nowSec);
      const feedsHealthy = healthy && !this.killSwitch;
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
   * In-memory state for a gateway snapshot: current windows, active calls, the last 900 1s bars
   * and the last 300 1m bars (the newest 1m bar may still be forming).
   */
  snapshotState(): { windows: WindowInfo[]; calls: ActiveCall[]; bars1s: Bar[]; bars1m: Bar[] } {
    const windows: WindowInfo[] = [];
    const calls: ActiveCall[] = [];
    for (const kind of KINDS) {
      const s = this.slots[kind];
      if (!s) continue;
      windows.push({ window: s.state.window, priceToBeat: s.state.priceToBeat ?? s.ptb, priceToBeatEst: s.ptbEst });
      if (s.state.call && s.published) calls.push({ call: s.state.call, public: this.publicMode });
    }
    const last = this.bars.at(-1);
    const bars1m = last ? resample(this.since(Math.floor(last.t / 60) * 60 - 299 * 60), 60).slice(-300) : [];
    return { windows, calls, bars1s: this.bars.slice(-900), bars1m };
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
        const minute = resample(this.since(b.t - 59), 60)[0];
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

  private async refreshKillSwitch(nowSec: number): Promise<void> {
    if (this.killReadSec !== null && nowSec - this.killReadSec < KILL_SWITCH_EVERY_SEC) return;
    this.killReadSec = nowSec;
    try {
      const on = await this.deps.repo.getKillSwitch();
      if (on !== this.killSwitch) this.log(`kill switch ${on ? 'ON: no callouts' : 'off'}`);
      this.killSwitch = on;
    } catch (err) {
      this.log(`db getKillSwitch failed (keeping ${this.killSwitch ? 'on' : 'off'}): ${errMsg(err)}`);
    }
  }

  private async stepKind(kind: MarketKind, nowSec: number, feedsHealthy: boolean): Promise<void> {
    const w = windowFor(kind, nowSec);
    let slot = this.slots[kind];
    if (!slot || slot.state.window.slug !== w.slug) slot = this.rollover(kind, w);
    if (slot.state.phase === 'WAITING') this.updatePriceToBeat(slot, false);

    const ptb = slot.state.priceToBeat ?? slot.ptb;
    const spec = this.model(kind);
    let ev: Evaluation | null = null;
    if (ptb !== null && this.bars.length > 0) {
      const ctx = buildContext({ nowSec, window: w, priceToBeat: ptb, bars1s: this.bars, book: this.book, deriv: this.deriv });
      ev = evaluate(ctx, spec);
    }

    const m = slot.market;
    const books = this.deps.books;
    const askUp = m ? books.bestAsk(m.upTokenId) : null;
    const askDown = m ? books.bestAsk(m.downTokenId) : null;
    const called = slot.state.call;
    const bidCalled = m && called ? books.bestBid(called.direction === 'UP' ? m.upTokenId : m.downTokenId) : null;

    const { state, events } = stepWindow(
      slot.state,
      { nowSec, feedsHealthy, priceToBeat: ptb, eval: ev, askUp, askDown, bidCalled },
      spec.version,
    );
    slot.state = state;
    for (const e of events) await this.handle(e, slot, nowSec, askUp, askDown);

    if (ev) {
      this.deps.bus.publish({ t: 'scan', kind, agree: ev.agree, total: ev.total, direction: ev.direction, grade: ev.grade });
    }
  }

  private rollover(kind: MarketKind, w: MarketWindow): Slot {
    this.slots[kind]?.abort.abort();
    const slot: Slot = { state: initWindow(w), market: null, abort: new AbortController(), ptb: null, ptbEst: false, published: false };
    this.slots[kind] = slot;
    const lookup = this.deps.waitForMarket(w, { signal: slot.abort.signal }).then(
      (market) => {
        if (!market || slot.abort.signal.aborted) return;
        slot.market = market;
        this.hook('books.track', () => this.retrack());
      },
      (err) => this.log(`market lookup ${w.slug}: ${errMsg(err)}`),
    );
    this.trackPromise(lookup);
    this.updatePriceToBeat(slot, true);
    return slot;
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

  /** Chainlink TWAP at the window start, else the exchange twap60 (est.). Publishes on change. */
  private updatePriceToBeat(slot: Slot, force: boolean): void {
    const start = slot.state.window.start;
    const chainlink = this.deps.chainlink.valueAt(start);
    const value = chainlink ?? twap60(this.since(start - 60), start);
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
        const value = e.type === 'WARNING' ? e.p : e.bid;
        this.track('insertEvent', () => repo.insertEvent(e.callId, e.type, at, value));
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
        this.log(`entry fill ${call.id}: book too thin for $${config.entryStakeUsd}, not recorded`);
        return;
      }
      const at = new Date(this.nowMs());
      await this.track('setEntryFill', () => this.deps.repo.setEntryFill(call.id, fill.avgPrice, at));
      this.hook('onEntryFill', () => this.hooks.onEntryFill?.(call.id, fill.avgPrice));
    } catch (err) {
      this.log(`entry fill ${call.id}: ${errMsg(err)}`);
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
