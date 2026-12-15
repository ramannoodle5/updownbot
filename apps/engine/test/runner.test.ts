import { EventEmitter } from 'node:events';
import {
  type Bar, type Level, type MarketKind, type MarketWindow, type ModelSpec, type PublishedCall, type Trade, type Venue, ExchangeClock, V0_MODEL, burstWinRate, burstZ, config, twap60,
} from '@dexup/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeBars } from '../../../packages/core/test/fixtures.ts';
import { Bus, type LiveMessage } from '../src/bus.ts';
import type { FeedHubEvents } from '../src/feeds/hub.ts';
import type { MarketTokens } from '../src/polymarket/gamma.ts';
import type { CalloutRow } from '../src/db/repo.ts';
import { DB_STATEMENT_TIMEOUT_MS } from '../src/db/client.ts';
import { BAR_GRACE_MS, DB_TIMEOUT_MS, INSERT_TIMEOUT_MS, Runner, msToNextBarSecond, type RunnerRepo } from '../src/runner.ts';
import { calloutRow } from './fixtures/calloutRow.ts';

// These tests drive publishing, fills and persistence with the model's graded calls (first seconds
// of a window). The live 5m burst rule has its own test at the end of this file.
const liveRules = { ...config.callRules };
beforeAll(() => { config.callRules = { '5m': 'grades', '15m': 'grades' }; });
afterAll(() => { config.callRules = liveRules; });

const T0 = 1_765_584_000; // multiple of 900: both 5m and 15m windows open at T0 + 3600
const OPEN = T0 + 3600;
const VENUES: Venue[] = ['binance-fut', 'binance-spot', 'coinbase', 'bybit'];

/** 40 min of chop, then a strong uptrend (one-sided taker flow) that runs on past OPEN. */
function buildStrongUptrend(): Bar[] {
  const chop = makeBars({ n: 2400, drift: 0, buyShare: 0.5, seed: 11 });
  const end = chop[chop.length - 1]!;
  const trend = makeBars({ n: 1500, drift: 1.0, buyShare: 0.7, seed: 12, volPerSec: 6, t0: end.t + 1, p0: end.c });
  return [...chop, ...trend];
}
/** Built once (it is deterministic); tests only read it. */
const STRONG = buildStrongUptrend();
const strongUptrend = (): Bar[] => STRONG;

/** n seconds of flat chop ending at t0 + n - 1 (default: just before OPEN). */
function flat(n: number, t0 = OPEN - n): Bar[] {
  return makeBars({ n, drift: 0, buyShare: 0.5, seed: 5, t0 });
}

/**
 * Scripted trades reproducing a fixture bar: the other venues' net flow first (at c), then four
 * Binance-futures trades at o, h, l, c carrying the futures net flow and the balanced remainder.
 * Live bars take OHLC from futures, so the runner's bar equals the fixture bar.
 */
function barTrades(b: Bar, seq: { n: number }): Trade[] {
  const legs: [Venue, 'buy' | 'sell', number, number][] = [];
  let net = 0;
  for (const v of VENUES) {
    const d = b.venueDelta[v];
    net += Math.abs(d);
    if (d !== 0 && v !== 'binance-fut') legs.push([v, d > 0 ? 'buy' : 'sell', Math.abs(d), b.c]);
  }
  const half = Math.max(0, b.buyVol + b.sellVol - net) / 2;
  const df = b.venueDelta['binance-fut'];
  legs.push(
    ['binance-fut', 'buy', half, b.o],
    ['binance-fut', 'sell', half, b.h],
    ['binance-fut', df >= 0 ? 'buy' : 'sell', Math.abs(df), b.l],
    ['binance-fut', 'buy', 0, b.c],
  );
  return legs.map(([venue, side, size, price], i) => ({ venue, side, size, price, id: String(seq.n++), tsMs: b.t * 1000 + i * 10 }));
}

type Call = { fn: string; args: unknown[] };

const LAST_SEEN = { 'binance-fut': 1, 'binance-spot': null, coinbase: 2, bybit: null };

interface RepoOpts {
  killSwitch?: boolean;
  failAll?: boolean;
  /** Only these functions fail. */
  fail?: string[];
  /** These functions never settle (a hung database). */
  hang?: string[];
  /** These functions settle after this many ms (a slow but live database). */
  slowMs?: Record<string, number>;
  /** Row returned by calloutById (a call already on record for that slug). */
  existing?: CalloutRow | null;
  existingEvents?: { type: 'WARNING' | 'LOCK_IN'; value: number; at: Date }[];
}

function fakeRepo(opts: RepoOpts = {}) {
  const calls: Call[] = [];
  const rec = <T>(fn: string, ret: T | ((...a: unknown[]) => T)) => async (...args: unknown[]): Promise<T> => {
    calls.push({ fn, args });
    if (opts.failAll || opts.fail?.includes(fn)) throw new Error('db down');
    if (opts.hang?.includes(fn)) return new Promise<T>(() => {});
    const slow = opts.slowMs?.[fn];
    if (slow) await new Promise((r) => setTimeout(r, slow));
    return typeof ret === 'function' ? (ret as (...a: unknown[]) => T)(...args) : ret;
  };
  const repo: RunnerRepo = {
    insertCallout: rec('insertCallout', undefined),
    setEntryFill: rec('setEntryFill', true),
    insertEvent: rec('insertEvent', undefined),
    insertHidden: rec('insertHidden', undefined),
    upsertBars1s: rec('upsertBars1s', undefined),
    insertBar1m: rec('insertBar1m', undefined),
    getKillSwitch: rec('getKillSwitch', opts.killSwitch ?? false),
    recentBars1s: rec('recentBars1s', []),
    recentBars1m: rec('recentBars1m', []),
    calloutById: rec('calloutById', (id) => (opts.existing && opts.existing.id === id ? opts.existing : null)),
    calloutEvents: rec('calloutEvents', opts.existingEvents ?? []),
    setFeedHealth: rec('setFeedHealth', undefined),
    setEngineHeartbeat: rec('setEngineHeartbeat', undefined),
  };
  const of = (fn: string) => calls.filter((c) => c.fn === fn).map((c) => c.args);
  return { repo, calls, of };
}

function fakeBooks(asks: Level[], bid = 0.48) {
  const tracked: string[][] = [];
  return {
    tracked,
    track: (ids: string[]) => void tracked.push([...ids]),
    bestAsk: () => asks[0]?.[0] ?? null,
    bestBid: () => bid,
    asks: () => asks,
  };
}

const tokensFor = (w: MarketWindow): MarketTokens => ({ slug: w.slug, upTokenId: `${w.slug}-up`, downTokenId: `${w.slug}-down` });

function setup(opts: {
  publicMode?: boolean;
  killSwitch?: boolean;
  failDb?: boolean;
  repo?: RepoOpts;
  chainlink?: (tsSec: number) => number | null;
  asks?: Level[];
  bid?: number;
  healthy?: boolean;
  model?: (kind: MarketKind) => ModelSpec;
  clock?: ExchangeClock;
  nowMs?: () => number;
  dbTimeoutMs?: number;
  insertTimeoutMs?: number;
} = {}) {
  const hub = new EventEmitter<FeedHubEvents>();
  const bus = new Bus();
  const msgs: LiveMessage[] = [];
  bus.on('message', (m) => msgs.push(m));
  const db = fakeRepo({ killSwitch: opts.killSwitch, failAll: opts.failDb, ...opts.repo });
  const books = fakeBooks(opts.asks ?? [[0.5, 1000]], opts.bid);
  const scheduled: { fn: () => void; ms: number }[] = [];
  const waits: { window: MarketWindow; signal: AbortSignal }[] = [];
  const logs: string[] = [];
  const entryFills: [string, number][] = [];
  const onCallout: [PublishedCall, string][] = [];
  const onResume: [PublishedCall, string, number | null][] = [];
  const onEvent: [string, string, number][] = [];
  let clockSec = 0;
  const runner = new Runner({
    hub,
    health: { healthy: () => opts.healthy ?? true, lastSeen: () => LAST_SEEN },
    books,
    chainlink: { valueAt: opts.chainlink ?? (() => null) },
    waitForMarket: async (window, { signal }) => {
      waits.push({ window, signal });
      return tokensFor(window);
    },
    repo: db.repo,
    bus,
    publicMode: opts.publicMode ?? false,
    model: opts.model ?? ((kind) => V0_MODEL(kind)),
    schedule: (fn, ms) => void scheduled.push({ fn, ms }),
    nowMs: opts.nowMs ?? (() => clockSec * 1000),
    // Trades arrive in the second they happened (no clock offset) and ticks land on the second.
    clock: opts.clock ?? new ExchangeClock({ graceMs: 0 }),
    log: (m) => void logs.push(m),
    dbTimeoutMs: opts.dbTimeoutMs,
    insertTimeoutMs: opts.insertTimeoutMs,
    hooks: {
      onCallout: (call, ctx) => void onCallout.push([call, ctx.tokenId]),
      onEntryFill: (id, price) => void entryFills.push([id, price]),
      onResume: (call, ctx, entryFill) => void onResume.push([call, ctx.tokenId, entryFill]),
      onEvent: (id, type, value) => void onEvent.push([id, type, value]),
    },
  });
  const seq = { n: 0 };
  const feed = (b: Bar) => {
    for (const t of barTrades(b, seq)) hub.emit('trade', t);
  };
  /**
   * Feeds every bar before `fromSec` and ticks once at fromSec, then one bar + one tick per second up
   * to toSec, or until `stop(next second)` is true.
   */
  const play = async (bars: Bar[], fromSec: number, toSec: number, stop?: (sec: number) => boolean) => {
    for (const b of bars) if (b.t < fromSec) feed(b);
    const byT = new Map(bars.map((b) => [b.t, b]));
    clockSec = fromSec;
    await runner.tick(fromSec);
    for (let s = fromSec + 1; s <= toSec && !stop?.(s); s++) {
      const b = byT.get(s - 1);
      if (b) feed(b);
      clockSec = s;
      await runner.tick(s);
    }
    await runner.flush();
  };
  const callouts = () => msgs.filter((m): m is Extract<LiveMessage, { t: 'callout' }> => m.t === 'callout').map((m) => m.call);
  const fiveMinCalled = () => callouts().some((c) => c.window.kind === '5m');
  return {
    runner, hub, bus, msgs, db, books, scheduled, waits, logs, entryFills, onCallout, onResume, onEvent, feed, play,
    callouts, fiveMinCalled,
  };
}

describe('Runner', () => {
  // Each mode stops 30 s after the 5m call (enough to see no second call follows), so the test
  // is fast and never near the timeout.
  it.each([false, true])('publishes one callout in a strong window and persists it (PUBLIC_MODE %s)', async (publicMode) => {
    const r = setup({ publicMode });
    const call5 = () => r.callouts().find((c) => c.window.kind === '5m');
    await r.play(strongUptrend(), OPEN, OPEN + 240, (s) => s > (call5()?.publishedSec ?? Infinity) + 30);
    expect(r.msgs.filter((m) => m.t === 'scan').length).toBeGreaterThan(2 * 30); // it ran past the call
    const calls5 = r.callouts().filter((c) => c.window.kind === '5m');
    expect(calls5).toHaveLength(1);
    const call = calls5[0]!;
    expect(call).toMatchObject({ direction: 'UP', id: `btc-updown-5m-${OPEN}`, askAtPublish: 0.5 });
    expect(['A+', 'A', 'B']).toContain(call.grade);
    expect(call.publishedSec).toBeGreaterThanOrEqual(OPEN + 5);

    // Every published call was persisted first, once per window, with public = PUBLIC_MODE.
    const inserted = r.db.of('insertCallout');
    expect(inserted.map(([c]) => (c as PublishedCall).id)).toEqual(r.callouts().map((c) => c.id));
    expect(new Set(inserted.map(([c]) => (c as PublishedCall).id)).size).toBe(inserted.length);
    for (const [, isPublic] of inserted) expect(isPublic).toBe(publicMode);
    for (const m of r.msgs) if (m.t === 'callout') expect(m.public).toBe(publicMode);

    expect(r.onCallout.find(([c]) => c.id === call.id)?.[1]).toBe(`${call.window.slug}-up`);
    r.runner.stop();
  });

  it('entry fill recorded 10s after publish', async () => {
    const r = setup({ asks: [[0.5, 100], [0.6, 1000]] });
    await r.play(strongUptrend(), OPEN, OPEN + 240, r.fiveMinCalled);
    const call = r.callouts().find((c) => c.window.kind === '5m')!;
    expect(r.db.of('setEntryFill')).toEqual([]);
    expect(r.scheduled.length).toBeGreaterThanOrEqual(1);
    expect(r.scheduled.every((s) => s.ms === 10_000)).toBe(true);

    for (const s of r.scheduled) s.fn();
    await r.runner.flush();
    // $50 buys 100 @ 0.50, the other $50 buys 83.33 @ 0.60 → $100 / 183.33 shares.
    const expected = 100 / (100 + 50 / 0.6);
    const fill = r.db.of('setEntryFill').find(([id]) => id === call.id)!;
    expect(fill[1]).toBeCloseTo(expected, 12);
    expect(fill[2]).toBeInstanceOf(Date);
    expect(r.entryFills).toContainEqual([call.id, fill[1]]);
    r.runner.stop();
  });

  it('onEntryFill fires only when the fill was stored', async () => {
    for (const repo of [{ fail: ['setEntryFill'] }, {}] as RepoOpts[]) {
      const r = setup({ repo });
      if (!repo.fail) r.db.repo.setEntryFill = async () => false; // already set
      await r.play(strongUptrend(), OPEN, OPEN + 240, r.fiveMinCalled);
      for (const s of r.scheduled) s.fn();
      await r.runner.flush();
      expect(r.entryFills).toEqual([]);
      r.runner.stop();
    }
  });

  it('thin book at entry time records no fill', async () => {
    const r = setup({ asks: [[0.5, 10]] }); // $5 of depth: bestAsk 0.50 still lets the call through
    await r.play(strongUptrend(), OPEN, OPEN + 240, r.fiveMinCalled);
    expect(r.callouts().length).toBeGreaterThan(0);
    for (const s of r.scheduled) s.fn();
    await r.runner.flush();
    expect(r.db.of('setEntryFill')).toEqual([]);
    expect(r.entryFills).toEqual([]);
    expect(r.logs.filter((l) => /WARNING entry fill .* not recorded/.test(l))).toHaveLength(r.scheduled.length);
    r.runner.stop();
  });

  it('kill switch on → no callout', async () => {
    const r = setup({ killSwitch: true });
    await r.play(strongUptrend(), OPEN, OPEN + 240);
    expect(r.callouts()).toEqual([]);
    expect(r.db.of('insertCallout')).toEqual([]);
    // Read at most every 5 s, not every tick (241 ticks).
    const reads = r.db.of('getKillSwitch').length;
    expect(reads).toBeGreaterThan(0);
    expect(reads).toBeLessThanOrEqual(49);
    r.runner.stop();
  });

  it('window rollover emits window message with priceToBeat; est=true when chainlink unavailable', async () => {
    const bars = flat(1200);
    const r = setup();
    await r.play(bars, OPEN - 600, OPEN - 600);
    const first = r.msgs.filter((m) => m.t === 'window');
    expect(first.map((m) => m.t === 'window' && m.window.kind)).toEqual(['5m', '15m']);

    for (const b of bars) if (b.t >= OPEN - 600) r.feed(b);
    await r.runner.tick(OPEN);
    const rolled = r.msgs.filter((m) => m.t === 'window').slice(2);
    expect(rolled).toHaveLength(2); // both windows open at OPEN
    for (const m of rolled) {
      if (m.t !== 'window') throw new Error('unreachable');
      expect(m.window.start).toBe(OPEN);
      expect(m.priceToBeatEst).toBe(true);
      expect(m.priceToBeat).not.toBeNull();
      // est. = twap60 of the live bars, which are futures-priced (the model's training prices)
      const closes = r.msgs.flatMap((x) => (x.t === 'bar' ? [x.bar] : []));
      expect(m.priceToBeat).toBeCloseTo(twap60(closes, OPEN)!, 9);
      expect(m.priceToBeat).toBeCloseTo(twap60(bars, OPEN)!, 9);
    }
    // The previous windows' market waits were aborted; the new ones are tracked once found.
    expect(r.waits.filter((w) => w.window.start < OPEN).every((w) => w.signal.aborted)).toBe(true);
    await r.runner.flush();
    expect(r.books.tracked.at(-1)!.sort()).toEqual(
      [`btc-updown-5m-${OPEN}-up`, `btc-updown-5m-${OPEN}-down`, `btc-updown-15m-${OPEN}-up`, `btc-updown-15m-${OPEN}-down`].sort(),
    );
    r.runner.stop();
  });

  it('price to beat comes from chainlink when available (est=false)', async () => {
    const r = setup({ chainlink: (ts) => (ts === OPEN ? 101_234.5 : null) });
    await r.play(flat(1200), OPEN, OPEN);
    const wins = r.msgs.filter((m) => m.t === 'window');
    expect(wins).toHaveLength(2);
    for (const m of wins) expect(m).toMatchObject({ priceToBeat: 101_234.5, priceToBeatEst: false });
    r.runner.stop();
  });

  it('the official price to beat replaces the estimate when Polymarket publishes it, even after a call; the call keeps what it recorded', async () => {
    const bars = strongUptrend();
    const base = twap60(bars, OPEN)!;
    let published: number | null = null; // Polymarket publishes ~45 s in
    const r = setup({ chainlink: (ts) => (ts === OPEN ? published : null) });
    await r.play(bars, OPEN, OPEN + 120);
    const call = r.callouts().find((c) => c.window.kind === '5m')!;
    expect(call.priceToBeat).toBeCloseTo(base, 9); // recorded before the official value was out
    published = base - 14.5;
    await r.play(bars, OPEN + 121, OPEN + 122);
    const win5 = r.msgs.filter((m) => m.t === 'window' && m.window.kind === '5m' && m.window.start === OPEN);
    expect(win5.at(-1)).toMatchObject({ priceToBeat: base - 14.5, priceToBeatEst: false });
    expect(r.runner.snapshotState().windows.find((w) => w.window.kind === '5m')).toMatchObject({ priceToBeat: base - 14.5, priceToBeatEst: false });
    expect(r.logs).toContain(`price to beat btc-updown-5m-${OPEN}: official ${(base - 14.5).toFixed(2)}, exchange ${base.toFixed(2)} (gap 14.50)`);
    r.runner.stop();
  });

  it("the next window's estimate is the exchange twap60 minus the last measured gap; a wild gap is ignored", async () => {
    const bars = flat(1200, OPEN - 900).concat(flat(700, OPEN + 300));
    const next = OPEN + 300;
    const official = new Map<number, number>();
    const r = setup({ chainlink: (ts) => official.get(ts) ?? null });
    await r.play(bars, OPEN, OPEN + 10);
    official.set(OPEN, twap60(bars, OPEN)! - 15);
    await r.play(bars, OPEN + 11, next);
    const est = r.msgs.filter((m) => m.t === 'window' && m.window.kind === '5m' && m.window.start === next).at(-1);
    expect(est).toMatchObject({ priceToBeatEst: true });
    expect((est as { priceToBeat: number }).priceToBeat).toBeCloseTo(twap60(bars, next)! - 15, 6);
    official.set(next, twap60(bars, next)! - 5_000); // bad data: shown (it is Polymarket's), gap not learned
    await r.play(bars, next + 1, next + 2);
    expect(r.logs.some((l) => l.includes('gap too large, not used'))).toBe(true);
    r.runner.stop();
  });

  it('scan messages carry the win chance (p in the leaning direction, pUp) but never an edge', async () => {
    const r = setup();
    await r.play(strongUptrend(), OPEN, OPEN + 60);
    const scans = r.msgs.filter((m): m is Extract<LiveMessage, { t: 'scan' }> => m.t === 'scan');
    expect(scans.length).toBe(61 * 2); // once per tick per kind
    for (const s of scans) {
      expect(Object.keys(s).sort()).toEqual(['agree', 'askDown', 'askUp', 'direction', 'grade', 'kind', 'p', 'pUp', 't', 'total']);
      expect(s.p).toBeCloseTo(s.direction === 'UP' ? s.pUp! : 1 - s.pUp!, 12);
      expect(s.p).toBeGreaterThanOrEqual(0.5);
      expect(s).not.toHaveProperty('edge');
    }
    // One bar message per closed bar, not per kind.
    const bars = r.msgs.filter((m) => m.t === 'bar').map((m) => (m.t === 'bar' ? m.bar.t : 0));
    expect(new Set(bars).size).toBe(bars.length);
    expect(bars.at(-1)).toBe(OPEN + 59);
    r.runner.stop();
  });

  it('persists closed 1s bars every tick and a 1m bar when a minute closes', async () => {
    const r = setup();
    await r.play(flat(1200), OPEN - 1, OPEN + 1);
    const upserts = r.db.of('upsertBars1s').map(([rows]) => rows as { t: number }[]);
    expect(upserts.at(-1)!.map((b) => b.t)).toEqual([OPEN]);
    expect(upserts.at(-2)!.map((b) => b.t)).toEqual([OPEN - 1]);
    const minutes = r.db.of('insertBar1m').map(([b]) => (b as { t: number }).t);
    expect(minutes.at(-1)).toBe(OPEN - 60);
    expect(minutes).not.toContain(OPEN);
    r.runner.stop();
  });

  it('never stores a 1m bar for a minute it saw only part of (a start mid-minute, or a hole)', async () => {
    const r = setup();
    const bars = flat(300, OPEN - 300).filter((b) => b.t >= OPEN - 280); // first trade 20 s into a minute
    const holed = bars.filter((b) => b.t < OPEN - 150 || b.t >= OPEN - 140); // aggregator flat-fills the hole
    await r.play(holed, OPEN - 279, OPEN);
    const minutes = r.db.of('insertBar1m').map(([b]) => (b as { t: number }).t);
    expect(minutes).not.toContain(OPEN - 300); // started at OPEN−280
    expect(minutes).toEqual([OPEN - 240, OPEN - 180, OPEN - 120, OPEN - 60]); // flat-filled seconds still count as covered
    // a restart: 1s bars warmed from the database up to OPEN−301, live trades from OPEN−280 → a hole
    const w = setup();
    const rows = flat(300, OPEN - 600).map(({ t, o, h, l, c, buyVol, sellVol }) => ({ t, o, h, l, c, buyVol, sellVol }));
    w.db.repo.recentBars1s = async () => rows;
    await w.runner.warmUp(OPEN - 300);
    await w.play(flat(300, OPEN - 300).filter((b) => b.t >= OPEN - 280), OPEN - 279, OPEN - 179);
    expect(w.db.of('insertBar1m').map(([b]) => (b as { t: number }).t)).toEqual([OPEN - 240]);
    r.runner.stop();
    w.runner.stop();
  });

  it('a tick that closes several seconds across minute boundaries still stores each full minute', async () => {
    const r = setup();
    for (const b of flat(300, OPEN - 300)) if (b.t < OPEN - 57) r.feed(b);
    await r.runner.tick(OPEN - 57); // the first tick closes OPEN−300 .. OPEN−58 at once
    await r.runner.flush();
    const minutes = r.db.of('insertBar1m').map(([b]) => b as { t: number; o: number; c: number });
    expect(minutes.map((b) => b.t)).toEqual([OPEN - 300, OPEN - 240, OPEN - 180, OPEN - 120]);
    // Each minute is its own 60 seconds, not padded with the seconds closed after it.
    const bars = flat(300, OPEN - 300);
    for (const m of minutes) expect(m.c).toBe(bars.find((b) => b.t === m.t + 59)!.c);
    r.runner.stop();
  });

  it('Coinbase snapshot replays (old seconds) are not late trades; the same trades live are', async () => {
    const replayAt = async (replay: boolean) => {
      const r = setup();
      await r.play(flat(1200), OPEN - 30, OPEN - 20);
      for (let i = 0; i < 50; i++) {
        r.hub.emit('trade', { venue: 'coinbase', id: `snap${i}`, tsMs: (OPEN - 200) * 1000 + i, price: 100_000, size: 0.1, side: 'buy', ...(replay ? { replay: true } : {}) });
      }
      await r.play([], OPEN - 19, OPEN - 10);
      return r;
    };
    const rep = await replayAt(true);
    expect(rep.logs.filter((l) => /late/.test(l))).toEqual([]);
    expect(rep.msgs.filter((m) => m.t === 'health')).toEqual([{ t: 'health', healthy: true }]);
    expect(rep.db.of('setEngineHeartbeat').map(([hb]) => (hb as { lateRatio: number }).lateRatio).every((x) => x === 0)).toBe(true);
    rep.runner.stop();
    const live = await replayAt(false);
    expect(live.logs.some((l) => l.startsWith('dropping late trades'))).toBe(true);
    live.runner.stop();
  });

  it('persists feed health and the engine heartbeat every 5 s', async () => {
    const r = setup({ publicMode: true });
    await r.play(flat(1200), OPEN, OPEN + 12);
    expect(r.db.of('setFeedHealth')).toEqual([[LAST_SEEN], [LAST_SEEN], [LAST_SEEN]]); // OPEN, +5, +10
    expect(r.db.of('setEngineHeartbeat')).toEqual([
      [{ at: OPEN * 1000, healthy: true, publicMode: true, clockOffsetMs: 0, lateRatio: 0 }],
      [{ at: (OPEN + 5) * 1000, healthy: true, publicMode: true, clockOffsetMs: 0, lateRatio: 0 }],
      [{ at: (OPEN + 10) * 1000, healthy: true, publicMode: true, clockOffsetMs: 0, lateRatio: 0 }],
    ]);
    r.runner.stop();

    // healthy = feeds healthy && kill switch off.
    for (const o of [{ killSwitch: true }, { healthy: false }]) {
      const k = setup(o);
      await k.play(flat(1200), OPEN, OPEN);
      expect(k.db.of('setEngineHeartbeat')).toEqual([[{ at: OPEN * 1000, healthy: false, publicMode: false, clockOffsetMs: 0, lateRatio: 0 }]]);
      k.runner.stop();
    }

    // DB errors are logged only.
    const f = setup({ repo: { fail: ['setFeedHealth', 'setEngineHeartbeat'] } });
    await f.play(flat(1200), OPEN, OPEN + 5);
    expect(f.logs.filter((l) => /db (setFeedHealth|setEngineHeartbeat) failed/.test(l)).length).toBe(4);
    expect(f.msgs.filter((m) => m.t === 'window').length).toBeGreaterThan(0);
    f.runner.stop();
  });

  it('health is emitted only when it changes', async () => {
    const r = setup();
    await r.play(flat(1200), OPEN, OPEN + 5);
    expect(r.msgs.filter((m) => m.t === 'health')).toEqual([{ t: 'health', healthy: true }]);
    r.runner.stop();
  });

  it('database errors are logged and never stop the loop', async () => {
    const r = setup({ failDb: true });
    await r.play(strongUptrend(), OPEN, OPEN + 60);
    expect(r.msgs.filter((m) => m.t === 'scan')).toHaveLength(61 * 2);
    expect(r.logs.some((l) => /db down/.test(l))).toBe(true);
    // A call that could not be recorded is never shown.
    expect(r.callouts()).toEqual([]);
    r.runner.stop();
  });
  it('kill switch fails closed until the first successful read', async () => {
    const r = setup({ repo: { fail: ['getKillSwitch'] } });
    await r.play(strongUptrend(), OPEN, OPEN + 120);
    expect(r.callouts()).toEqual([]);
    expect(r.logs.some((l) => /getKillSwitch failed \(keeping on\)/.test(l))).toBe(true);

    const ok = setup();
    let reads = 0;
    ok.db.repo.getKillSwitch = async () => {
      if (++reads <= 2) throw new Error('db down');
      return false;
    };
    await ok.play(strongUptrend(), OPEN, OPEN + 240, ok.fiveMinCalled);
    expect(ok.callouts()[0]!.publishedSec).toBeGreaterThanOrEqual(OPEN + 10); // third read is at OPEN + 10
    r.runner.stop();
    ok.runner.stop();
  });

  describe('a hung database never freezes the loop (DB reads the tick awaits time out)', () => {
    it('kill switch read: the tick finishes, the switch stays on (fails closed)', async () => {
      const r = setup({ dbTimeoutMs: 20, repo: { hang: ['getKillSwitch'] } });
      await r.play(strongUptrend(), OPEN, OPEN + 12);
      expect(r.msgs.filter((m) => m.t === 'scan')).toHaveLength(13 * 2);
      expect(r.callouts()).toEqual([]);
      expect(r.logs.some((l) => /getKillSwitch failed \(keeping on\).*timed out after 20 ms/.test(l))).toBe(true);
      expect(r.runner.lastTickMs).toBe((OPEN + 12) * 1000);
      r.runner.stop();
    });

    it('resume reads at rollover: the window starts fresh and the tick goes on', async () => {
      for (const hang of [['calloutById'], ['calloutEvents']]) {
        const slug = `btc-updown-5m-${OPEN}`;
        const existing = calloutRow({ id: slug, slug, kind: '5m', windowStart: OPEN, windowEnd: OPEN + 300 });
        const r = setup({ dbTimeoutMs: 20, repo: { hang, existing } });
        await r.play(flat(1200), OPEN, OPEN + 2);
        expect(r.msgs.filter((m) => m.t === 'scan').length).toBeGreaterThan(0);
        expect(r.logs.some((l) => new RegExp(`${hang[0]} .*timed out after 20 ms`).test(l))).toBe(true);
        r.runner.stop();
      }
    });

    it('insertCallout: a call that timed out is never shown (saved before shown)', async () => {
      const r = setup({ dbTimeoutMs: 20, insertTimeoutMs: 20, bid: 0.95, repo: { hang: ['insertCallout'] } });
      await r.play(strongUptrend(), OPEN, OPEN + 240);
      expect(r.db.of('insertCallout').length).toBeGreaterThan(0);
      expect(r.callouts()).toEqual([]);
      expect(r.msgs.filter((m) => m.t === 'event')).toEqual([]);
      expect(r.onCallout).toEqual([]);
      expect(r.logs.some((l) => /NOT published, db insertCallout failed: timed out after 20 ms/.test(l))).toBe(true);
      r.runner.stop();
    });
  });

  it('insertCallout waits longer than the other reads: a slow insert that commits is still shown', async () => {
    const r = setup({ dbTimeoutMs: 20, insertTimeoutMs: 500, bid: 0.95, repo: { slowMs: { insertCallout: 60 } } });
    await r.play(strongUptrend(), OPEN, OPEN + 240, () => r.callouts().length > 0);
    expect(r.callouts().length).toBeGreaterThan(0);
    expect(r.logs.some((l) => /NOT published/.test(l))).toBe(false);
    r.runner.stop();
  });

  it('the insertCallout timeout outlasts the server statement timeout (no saved-but-unseen call)', () => {
    expect(DB_TIMEOUT_MS).toBe(3000);
    expect(INSERT_TIMEOUT_MS).toBeGreaterThanOrEqual(DB_STATEMENT_TIMEOUT_MS + 1000);
  });

  it('a call that failed to persist never emits LOCK_IN', async () => {
    const control = setup({ bid: 0.95 });
    await control.play(strongUptrend(), OPEN, OPEN + 240, () => control.msgs.some((m) => m.t === 'event'));
    expect(control.msgs.find((m) => m.t === 'event')).toMatchObject({ type: 'LOCK_IN', value: 0.95 });

    const r = setup({ bid: 0.95, repo: { fail: ['insertCallout'] } });
    await r.play(strongUptrend(), OPEN, OPEN + 240);
    expect(r.db.of('insertCallout').length).toBeGreaterThan(0);
    expect(r.callouts()).toEqual([]);
    expect(r.msgs.filter((m) => m.t === 'event')).toEqual([]);
    expect(r.db.of('insertEvent')).toEqual([]);
    expect(r.onEvent).toEqual([]);
    expect(r.runner.snapshotState().calls).toEqual([]);
    control.runner.stop();
    r.runner.stop();
  });

  it('restart mid-window resumes the call on record (alerts, snapshot, scalps), never a second call', async () => {
    const slug = `btc-updown-5m-${OPEN}`;
    const existing = calloutRow({
      id: slug, slug, kind: '5m', windowStart: OPEN, windowEnd: OPEN + 300, direction: 'DOWN',
      publishedAt: new Date((OPEN + 10) * 1000), priceToBeat: 99_999, entryFill: 0.47, public: true,
    });
    const r = setup({ publicMode: false, repo: { existing }, bid: 0.95 });
    await r.play(strongUptrend(), OPEN + 30, OPEN + 60);
    expect(r.db.of('calloutById').map(([id]) => id)).toContain(slug);
    expect(r.db.of('insertCallout').filter(([c]) => (c as PublishedCall).id === slug)).toEqual([]);
    // The strong uptrend is against the resumed DOWN call: no warning (removed); the lock-in nudge still works.
    const alerts = r.msgs.filter((m) => m.t === 'event' && m.callId === slug);
    expect(alerts.map((m) => m.t === 'event' && m.type)).toEqual(['LOCK_IN']);
    expect(r.db.of('insertEvent').filter(([id]) => id === slug).map(([id, type]) => [id, type])).toEqual([[slug, 'LOCK_IN']]);
    const snap = r.runner.snapshotState().calls.find((c) => c.call.id === slug)!;
    expect(snap.public).toBe(true); // as recorded, not the current PUBLIC_MODE
    expect(snap.events).toEqual([{ type: 'LOCK_IN', value: 0.95, ts: expect.any(Number) }]);
    expect(snap.call).toMatchObject({ direction: 'DOWN', publishedSec: OPEN + 10, priceToBeat: 99_999, p: existing.p });
    expect(r.onResume).toEqual([[snap.call, `${slug}-down`, 0.47]]);
    expect(r.onCallout.filter(([c]) => c.id === slug)).toEqual([]);
    r.runner.stop();

    // Lock-in already sent before the restart: not sent again, and the banner survives. An old WARNING row is dropped.
    const again = setup({ bid: 0.95, repo: { existing, existingEvents: [
      { type: 'WARNING', value: 0.41, at: new Date((OPEN + 15) * 1000) },
      { type: 'LOCK_IN', value: 0.93, at: new Date((OPEN + 20) * 1000) },
    ] } });
    await again.play(strongUptrend(), OPEN + 30, OPEN + 60);
    expect(again.msgs.filter((m) => m.t === 'event' && m.callId === slug)).toEqual([]);
    expect(again.runner.snapshotState().calls.find((c) => c.call.id === slug)!.events)
      .toEqual([{ type: 'LOCK_IN', value: 0.93, ts: OPEN + 20 }]);
    again.runner.stop();
  });

  it('snapshotState: windows, the published call, last 900 1s and 300 1m bars; onTick after each tick', async () => {
    const r = setup({ publicMode: true });
    const ticks: number[] = [];
    (r.runner as unknown as { hooks: { onTick: (s: number) => void } }).hooks.onTick = (s) => void ticks.push(s);
    await r.play(strongUptrend(), OPEN, OPEN + 240, r.fiveMinCalled);
    const snap = r.runner.snapshotState();
    expect(snap.windows.map((w) => w.window.kind)).toEqual(['5m', '15m']);
    expect(snap.windows.every((w) => w.window.start === OPEN && w.priceToBeat !== null && w.priceToBeatEst)).toBe(true);
    const call5 = r.callouts().find((c) => c.window.kind === '5m')!;
    expect(snap.calls).toContainEqual({ call: call5, public: true, events: [] });
    expect(snap.healthy).toBe(true);
    expect(snap.bars1s).toHaveLength(900);
    expect(snap.bars1s.at(-1)!.t).toBe(ticks.at(-1)! - 1);
    const minutes = new Set(r.msgs.flatMap((m) => (m.t === 'bar' ? [Math.floor(m.bar.t / 60)] : [])));
    expect(snap.bars1m).toHaveLength(minutes.size); // only ~61 min of history here
    expect(snap.bars1m.every((b) => b.t % 60 === 0)).toBe(true);
    expect(ticks[0]).toBe(OPEN);
    r.runner.stop();
  });


  it('snapshot keeps the last 2 ended windows’ unresolved calls per kind, with their events, until resolved', async () => {
    const r = setup({ publicMode: true });
    await r.play(strongUptrend(), OPEN, OPEN + 240, r.fiveMinCalled);
    const call5 = r.callouts().find((c) => c.window.kind === '5m')!;
    const ids = () => r.runner.snapshotState().calls.map((c) => c.call.id);
    // The next window opens: the ended call stays in the snapshot (it is still waiting for its result).
    await r.runner.tick(OPEN + 300);
    expect(ids()).toContain(call5.id);
    expect(r.runner.snapshotState().calls.find((c) => c.call.id === call5.id)).toEqual({ call: call5, public: true, events: [] });
    await r.runner.tick(OPEN + 600); // one window later: still one of the last two
    expect(ids()).toContain(call5.id);
    await r.runner.tick(OPEN + 900); // older than the last two windows: dropped
    expect(ids()).not.toContain(call5.id);

    // A result removes it at once.
    const r2 = setup({ publicMode: true });
    await r2.play(strongUptrend(), OPEN, OPEN + 240, r2.fiveMinCalled);
    const c2 = r2.callouts().find((c) => c.window.kind === '5m')!;
    await r2.runner.tick(OPEN + 300);
    r2.bus.publish({ t: 'result', callId: c2.id, outcome: 'WIN' });
    expect(r2.runner.snapshotState().calls.map((c) => c.call.id)).not.toContain(c2.id);
    r.runner.stop();
    r2.runner.stop();
  });

  it('snapshot health follows the feeds', async () => {
    const r = setup({ healthy: false });
    await r.runner.tick(OPEN);
    expect(r.runner.snapshotState().healthy).toBe(false);
    r.runner.stop();
  });

  it('keeps at most 18000 1s bars; snapshot has the last 300 1m bars', async () => {
    const r = setup();
    const rows = flat(20_000, T0).map(({ t, o, h, l, c, buyVol, sellVol }) => ({ t, o, h, l, c, buyVol, sellVol }));
    r.db.repo.recentBars1s = async () => rows;
    expect(await r.runner.warmUp(T0 + 20_000)).toBe(18_000);
    const snap = r.runner.snapshotState();
    expect(snap.bars1m).toHaveLength(300);
    expect(snap.bars1m.at(-1)!.t).toBe(Math.floor((T0 + 19_999) / 60) * 60);
    r.runner.stop();
  });

  describe('Binance-futures prices (the model is trained on them)', () => {
    it('bar OHLC comes from futures while fresh and from every venue while stale (exchange time), logged once per transition', async () => {
      const r = setup();
      const GAP = [OPEN - 300, OPEN - 280]; // no futures trades in [GAP0, GAP1)
      let id = 0;
      for (let t = OPEN - 400; t < OPEN - 250; t++) {
        if (t < GAP[0]! || t >= GAP[1]!) r.hub.emit('trade', { venue: 'binance-fut', id: `f${id++}`, tsMs: t * 1000 + 100, price: 100_000, size: 1, side: 'buy' });
        r.hub.emit('trade', { venue: 'coinbase', id: `c${id++}`, tsMs: t * 1000 + 500, price: 100_050, size: 2, side: 'sell' });
        await r.runner.tick(t + 1); // the local clock (nowMs) stays at 0: freshness never reads it
      }
      const bars = r.msgs.flatMap((m) => (m.t === 'bar' ? [m.bar] : []));
      const at = (t: number) => bars.find((b) => b.t === t)!;
      // last futures trade at GAP0−1 + 0.1 s, staleFeedMs 3 s: second t is fresh while that trade is ≥ (t+1)·1000 − 3000,
      // so fresh through GAP0+1, stale from GAP0+2 until futures trade again
      expect(at(GAP[0]! - 1).c).toBe(100_000);
      expect(at(GAP[0]! + 1).c).toBe(100_000);
      expect(at(GAP[0]! + 2).c).toBe(100_050);
      expect(at(GAP[1]! - 1).c).toBe(100_050);
      expect(at(GAP[1]!).c).toBe(100_000);
      for (const b of bars) expect([b.buyVol, b.sellVol]).toEqual(b.t >= GAP[0]! && b.t < GAP[1]! ? [0, 2] : [1, 2]); // flow: every venue
      expect(r.logs.filter((l) => /^bar prices/.test(l))).toEqual([
        'bar prices: Binance futures',
        `bar prices: futures stale since ${GAP[0]! + 2}, using all venues`,
        'bar prices: Binance futures again',
      ]);
      r.runner.stop();
    });

    it('the model strike is the futures twap60 at the window start: a Chainlink price to beat that differs leaves p unchanged', async () => {
      const bars = strongUptrend();
      const base = twap60(bars, OPEN)!;
      const runWith = async (chainlink: number | null) => {
        const r = setup({ chainlink: (ts) => (ts === OPEN ? chainlink : null) });
        await r.play(bars, OPEN, OPEN + 240);
        const calls = r.callouts().filter((c) => c.window.kind === '5m');
        const scans = r.msgs.filter((m) => m.t === 'scan');
        const win = r.msgs.filter((m) => m.t === 'window' && m.window.start === OPEN && m.window.kind === '5m').at(-1);
        r.runner.stop();
        return { calls, scans, win };
      };
      const est = await runWith(null);
      const cl = await runWith(base + 500);
      expect(est.win).toMatchObject({ priceToBeat: base, priceToBeatEst: true });
      expect(cl.win).toMatchObject({ priceToBeat: base + 500, priceToBeatEst: false });
      expect(est.calls).toHaveLength(1);
      const strip = (c: PublishedCall) => ({ ...c, priceToBeat: 0 });
      expect(cl.calls.map(strip)).toEqual(est.calls.map(strip)); // same p, grade, direction, time
      expect(cl.calls[0]!.priceToBeat).toBe(base + 500); // the call records the settlement price
      expect(cl.scans).toEqual(est.scans);
    });
  });

  describe('1m history from bars_1m (backfilled klines), so 1m indicators work right after a start', () => {
    /** ema50Pos-only model: direction = side of the 50-minute EMA the price is on. */
    const ema50Only = (kind: '5m' | '15m') => {
      const s = V0_MODEL(kind);
      return { ...s, bias: 0, weights: s.weights.map((_, i) => (s.featureNames[i] === 'ema50Pos' ? 5 : 0)) };
    };
    const NOW = OPEN + 30;
    /** 5 h of stored 1m bars trending by `drift` $/s, ending at the minute before the 61 live seconds. */
    function history(drift: number) {
      const end = Math.floor((NOW - 61) / 60) * 60;
      const s1 = makeBars({ n: 300 * 60, drift, buyShare: 0.5, seed: 3, t0: end - 300 * 60, sigma: 1 });
      const rows: { t: number; o: number; h: number; l: number; c: number; buyVol: number; sellVol: number }[] = [];
      for (let i = 0; i < s1.length; i += 60) {
        const m = s1.slice(i, i + 60);
        rows.push({
          t: m[0]!.t, o: m[0]!.o, h: Math.max(...m.map((b) => b.h)), l: Math.min(...m.map((b) => b.l)), c: m.at(-1)!.c,
          buyVol: m.reduce((a, b) => a + b.buyVol, 0), sellVol: m.reduce((a, b) => a + b.sellVol, 0),
        });
      }
      return rows;
    }
    async function start(rows1m: ReturnType<typeof history>) {
      const r = setup({ model: ema50Only });
      const lastC = rows1m.at(-1)?.c ?? 100_000;
      const live = makeBars({ n: 61, drift: 0, buyShare: 0.5, seed: 9, t0: NOW - 61, p0: lastC, sigma: 0.5 })
        .map(({ t, o, h, l, c, buyVol, sellVol }) => ({ t, o, h, l, c, buyVol, sellVol }));
      r.db.repo.recentBars1s = async () => live;
      const asked: number[] = [];
      r.db.repo.recentBars1m = async (since) => (asked.push(since), rows1m);
      await r.runner.warmUp(NOW);
      await r.runner.tick(NOW);
      return { ...r, asked };
    }
    const lastScan = (r: Awaited<ReturnType<typeof start>>) => r.msgs.filter((m) => m.t === 'scan' && m.kind === '5m').at(-1);

    it('loads the last 300+ stored minutes on warm-up and serves them in the snapshot', async () => {
      const r = await start(history(0.3));
      expect(r.asked).toEqual([NOW - 301 * 60]);
      const snap = r.runner.snapshotState();
      expect(snap.bars1m).toHaveLength(300);
      expect(snap.bars1m.at(-1)!.t).toBe(Math.floor((NOW - 1) / 60) * 60);
      r.runner.stop();
    });

    it('the 1m indicators read the stored trend a minute after a start', async () => {
      const up = await start(history(0.5));
      expect(lastScan(up)).toMatchObject({ direction: 'UP' });
      up.runner.stop();
      const down = await start(history(-0.5));
      expect(lastScan(down)).toMatchObject({ direction: 'DOWN' });
      down.runner.stop();
    });

    it('Coinbase-filled minutes (no taker split) stay chart-only: the model warms from futures minutes only', async () => {
      const coinbase = history(-0.5).map((m) => ({ ...m, buyVol: 0, sellVol: 0 })); // a DOWN trend, Coinbase-tagged
      const r = await start(coinbase);
      expect(r.runner.snapshotState().bars1m).toHaveLength(300); // the chart keeps them
      const none = await start([]);
      expect(lastScan(r)).toEqual(lastScan(none)); // the model never saw them
      expect(lastScan(r)).not.toMatchObject({ direction: 'DOWN', agree: 1 });
      const futures = await start(history(-0.5));
      expect(lastScan(futures)).toMatchObject({ direction: 'DOWN' });
      for (const x of [r, none, futures]) x.runner.stop();
    });

    it('reloads the history on demand (after a backfill run), and survives a failing read', async () => {
      const r = setup({ model: ema50Only, repo: { fail: ['recentBars1m'] } });
      expect(await r.runner.loadHistory1m(NOW)).toBe(0);
      expect(r.logs.some((l) => /1m history/.test(l))).toBe(true);
      r.runner.stop();
      const ok = setup();
      ok.db.repo.recentBars1m = async () => history(0.1);
      expect(await ok.runner.loadHistory1m(NOW)).toBe(300);
      ok.runner.stop();
    });
  });

  it('warms the bar buffer from the database on start', async () => {
    const r = setup();
    const rows = flat(600, T0).map(({ t, o, h, l, c, buyVol, sellVol }) => ({ t, o, h, l, c, buyVol, sellVol }));
    r.db.repo.recentBars1s = async () => rows;
    expect(await r.runner.warmUp(T0 + 600)).toBe(600);
    expect(r.runner.snapshotState().bars1s).toHaveLength(600);
    await r.runner.tick(T0 + 600);
    const w = r.msgs.find((m) => m.t === 'window');
    expect(w).toMatchObject({ priceToBeatEst: true });
    expect(w?.t === 'window' && w.priceToBeat).toBeCloseTo(twap60(flat(600, T0), T0 + 600)!, 9);
    r.runner.stop();
  });
});

describe('Runner on exchange time (P0: a PC clock 1.6 s ahead dropped every trade)', () => {
  const E0 = OPEN - 90;
  const E1 = OPEN + 30;
  type Ev = { local: number; trade?: Trade; tick?: number };

  /**
   * The real loop: trades (exchange time tsMs) reach the PC `latency(venue)` ms later on a local
   * clock `offsetMs` ahead; the engine ticks at local second + 250 ms. Production clock (750 ms grace).
   */
  async function live(offsetMs: number, latency: (venue: Venue, sec: number) => number = () => 50) {
    let localMs = 0;
    const r = setup({ clock: new ExchangeClock(), nowMs: () => localMs });
    const windowAt: number[] = [];
    r.bus.on('message', (m) => void (m.t === 'window' && m.window.kind === '5m' && m.window.start === OPEN && windowAt.push(localMs)));
    const evs: Ev[] = [];
    let id = 0;
    for (let t = E0; t < E1; t++) {
      for (const [venue, ms] of [['binance-fut', 100], ['coinbase', 400], ['binance-fut', 800]] as const) {
        const tsMs = t * 1000 + ms;
        evs.push({ local: tsMs + offsetMs + latency(venue, t), trade: { venue, id: String(id++), tsMs, price: 100_000 + t - E0, size: 1, side: 'buy' } });
      }
    }
    const first = Math.ceil((E0 * 1000 + offsetMs) / 1000);
    for (let L = first; L * 1000 + 250 < E1 * 1000 + offsetMs; L++) evs.push({ local: L * 1000 + 250, tick: L });
    evs.sort((a, b) => a.local - b.local || (a.tick === undefined ? -1 : 1));
    for (const e of evs) {
      localMs = e.local;
      if (e.trade) r.hub.emit('trade', e.trade);
      else await r.runner.tick(e.tick!);
    }
    await r.runner.flush();
    return { ...r, windowAt };
  }

  for (const offset of [1600, -1600, 0]) {
    it(`aggregates every trade with the local clock ${offset} ms off, and steps windows on exchange time`, async () => {
      const r = await live(offset);
      const bars = r.runner.snapshotState().bars1s;
      expect(bars[0]!.t).toBe(E0);
      expect(bars.length).toBeGreaterThan(110);
      expect(bars.filter((b) => b.trades !== 3)).toEqual([]);
      expect(bars.every((b, i) => b.c === 100_000 + i)).toBe(true);
      expect(r.logs.filter((l) => /late/.test(l))).toEqual([]);
      // The OPEN window starts once exchange time (− grace) reaches OPEN, whatever the local clock says.
      expect(r.windowAt).toHaveLength(1);
      expect(r.windowAt[0]! - offset).toBeGreaterThanOrEqual(OPEN * 1000 + 750);
      expect(r.windowAt[0]! - offset).toBeLessThan(OPEN * 1000 + 750 + 1000 + 50);
      const hb = r.db.of('setEngineHeartbeat').at(-1)![0] as { clockOffsetMs: number; lateRatio: number; healthy: boolean };
      expect(hb).toMatchObject({ clockOffsetMs: offset + 50, lateRatio: 0, healthy: true });
      r.runner.stop();
    });
  }

  it('main ticks just after each bar second becomes closable (msToNextBarSecond)', () => {
    for (const offset of [0, 1600, -1600, 1878, 42]) {
      const clock = new ExchangeClock({ graceMs: BAR_GRACE_MS });
      clock.observe(5_000_000 + offset, 5_000_000); // one trade: offset = local − exchange
      for (const now of [5_000_123, 5_000_999, 5_001_500]) {
        const d = msToNextBarSecond(now, clock.offsetMs(now));
        expect(d).toBeGreaterThanOrEqual(10);
        expect(d).toBeLessThanOrEqual(1010);
        // The bar second advances by exactly one at the fire time, and not 11 ms earlier.
        expect(clock.closableSec(now + d)).toBe(clock.closableSec(now) + 1);
        expect(clock.closableSec(now + d - 11)).toBe(clock.closableSec(now));
      }
    }
  });

  it('a primary venue whose trades all arrive late marks the feeds UNHEALTHY, loudly, until they are on time again', async () => {
    // Coinbase 3 s behind for 30 s (its trades miss their open second), on time otherwise.
    const r = await live(1600, (v, t) => (v === 'coinbase' && t >= OPEN - 60 && t < OPEN - 30 ? 3000 : 50));
    const late = r.logs.filter((l) => /late/.test(l));
    expect(late[0]).toMatch(/^dropping late trades: clock offset ~1650 ms \(\d+% late in 10 s\)$/);
    expect(late.at(-1)).toBe('late trades stopped');
    expect(r.msgs.filter((m) => m.t === 'health')).toEqual([
      { t: 'health', healthy: true }, { t: 'health', healthy: false }, { t: 'health', healthy: true },
    ]);
    const ratios = r.db.of('setEngineHeartbeat').map(([hb]) => (hb as { lateRatio: number }).lateRatio);
    expect(Math.max(...ratios)).toBeGreaterThan(0.2);
    r.runner.stop();
  });
});

describe('Runner warm-up gate (seen live: a call at p = 0.98 minutes after a cold start)', () => {
  it('a cold start only scans, flagged warming, until the context is like training; the same data warmed from the database calls', async () => {
    const all = strongUptrend();
    const cold = setup({ publicMode: true });
    await cold.play(all.filter((b) => b.t >= OPEN - 600), OPEN, OPEN + 240);
    expect(cold.callouts()).toEqual([]);
    const scans = cold.msgs.filter((m): m is Extract<LiveMessage, { t: 'scan' }> => m.t === 'scan');
    expect(scans.length).toBeGreaterThan(200);
    expect(scans.every((s) => s.warming === true)).toBe(true);
    // Progress rides on every warming scan; the log says what is short at most every 5 minutes.
    expect(scans[0]!.warmup).toEqual({ bars1s: 300, need1s: 600, bars1m: 10, need1m: 60 });
    expect(scans.at(-1)!.warmup).toEqual({ bars1s: 540, need1s: 600, bars1m: 14, need1m: 60 });
    const lines = cold.logs.filter((l) => /^warm(ing|-up complete| again)/.test(l));
    expect(lines).toHaveLength(1); // 241 s of warming: the first line only
    expect(lines[0]).toMatch(/^warming up, no calls yet: traded 1s bars 300\/600, model 1m bars 10\/60; short: 1s bars 600\/900, /);
    cold.runner.stop();

    const warm = setup({ publicMode: true });
    const rows = all.filter((b) => b.t < OPEN - 600).map(({ t, o, h, l, c, buyVol, sellVol }) => ({ t, o, h, l, c, buyVol, sellVol }));
    warm.db.repo.recentBars1s = async () => rows;
    await warm.runner.warmUp(OPEN - 600);
    await warm.play(all.filter((b) => b.t >= OPEN - 600), OPEN, OPEN + 240, warm.fiveMinCalled);
    expect(warm.fiveMinCalled()).toBe(true);
    expect(warm.msgs.some((m) => m.t === 'scan' && (m.warming || m.warmup))).toBe(false);
    expect(warm.logs.filter((l) => /^warm(ing|-up complete| again)/.test(l))).toEqual(['warm-up complete: calls enabled']);
    warm.runner.stop();
  });

  it('logs progress at most every 5 minutes and "warm-up complete" once', async () => {
    const all = strongUptrend();
    const r = setup();
    // 16 minutes of live bars from cold: the 1s gate opens after 900 s, the 1m gate (60 minutes) never.
    await r.play(all.filter((b) => b.t >= OPEN - 960), OPEN - 959, OPEN);
    const lines = r.logs.filter((l) => /^warm(ing|-up complete| again)/.test(l));
    expect(lines).toHaveLength(4); // at OPEN − 959, −659, −359, −59
    expect(lines.every((l) => l.startsWith('warming up, no calls yet: '))).toBe(true);
    expect(lines.at(-1)).toMatch(/traded 1s bars 600\/600, model 1m bars (\d+)\/60; short: 1m bars \1\/60$/); // only the 1m bars are short
    r.runner.stop();
  }, 15_000); // ~1 s alone: 960 ticks of two cold evaluations

  it('an open call still gets its lock-in nudge while the context is warming', async () => {
    const slug = `btc-updown-5m-${OPEN}`;
    // A DOWN call on record, against the strong uptrend.
    const existing = calloutRow({
      id: slug, slug, kind: '5m', windowStart: OPEN, windowEnd: OPEN + 300, direction: 'DOWN',
      publishedAt: new Date((OPEN + 10) * 1000), priceToBeat: 99_999, entryFill: 0.47, public: true,
    });
    const cold = setup({ repo: { existing }, bid: 0.95 });
    await cold.play(strongUptrend().filter((b) => b.t >= OPEN - 600), OPEN + 30, OPEN + 60);
    expect(cold.msgs.some((m) => m.t === 'scan' && m.warming)).toBe(true);
    const events = cold.msgs.filter((m) => m.t === 'event');
    expect(events.map((m) => m.t === 'event' && m.type)).toEqual(['LOCK_IN']);
    cold.runner.stop();
  });
});

describe('5m and 15m are separate markets: neither call blocks or alters the other', () => {
  /** P(up) = 0.5 always: the market never calls (grade D). */
  const MUTE = (kind: MarketKind): ModelSpec => ({ ...V0_MODEL(kind), version: `mute-${kind}`, weights: V0_MODEL(kind).weights.map(() => 0) });
  /** Plays the strong window until 20 s after every market in `wait` has called (both: ~OPEN + 25). */
  const run = async (model?: (kind: MarketKind) => ModelSpec, wait: MarketKind[] = ['5m', '15m']) => {
    const r = setup({ model, publicMode: true });
    const calledAt = (k: MarketKind) => r.callouts().find((c) => c.window.kind === k)?.publishedSec ?? Infinity;
    await r.play(strongUptrend(), OPEN, OPEN + 300, (s) => wait.every((k) => s > calledAt(k) + 20));
    return r;
  };
  const strip = (c: PublishedCall | undefined) => c && { ...c };

  it('both markets hold a live call at once; muting one leaves the other call identical', async () => {
    const both = await run();
    const c5 = both.callouts().find((c) => c.window.kind === '5m');
    const c15 = both.callouts().find((c) => c.window.kind === '15m');
    expect(c5).toBeDefined();
    expect(c15).toBeDefined();
    expect(c5!.id).not.toBe(c15!.id);
    // Both live at the same moment, each in the snapshot with its own events.
    expect(both.runner.snapshotState().calls.map((c) => c.call.id).sort()).toEqual([c5!.id, c15!.id].sort());
    expect(both.db.of('insertCallout').map(([c]) => (c as PublishedCall).id).sort()).toEqual([c5!.id, c15!.id].sort());
    both.runner.stop();

    const only5 = await run((k) => (k === '15m' ? MUTE(k) : V0_MODEL(k)), ['5m']);
    expect(only5.callouts().map(strip)).toEqual([strip(c5)]);
    only5.runner.stop();
    const only15 = await run((k) => (k === '5m' ? MUTE(k) : V0_MODEL(k)), ['15m']);
    expect(only15.callouts().map(strip)).toEqual([strip(c15)]);
    only15.runner.stop();
  });

  it("a market's own grade cutoffs and edge never change the other market's call", async () => {
    const base = await run();
    const c5 = base.callouts().find((c) => c.window.kind === '5m');
    const c15 = base.callouts().find((c) => c.window.kind === '15m');
    base.runner.stop();
    const strict = { 'A+': { minP: 0.99, minAgree: 1 }, A: { minP: 0.99, minAgree: 1 }, B: { minP: 0.99, minAgree: 1 } };
    const tuned = { grades: { ...config.gradesByKind }, edge: { ...config.minEdgeByKind } };
    try {
      config.gradesByKind = { ...tuned.grades, '15m': strict };
      config.minEdgeByKind = { ...tuned.edge, '15m': 0.5 };
      const r = await run(undefined, ['5m']);
      expect(r.callouts().map(strip)).toEqual([strip(c5)]);
      r.runner.stop();
      config.gradesByKind = { ...tuned.grades, '5m': strict };
      config.minEdgeByKind = { ...tuned.edge, '5m': 0.5 };
      const s = await run(undefined, ['15m']);
      expect(s.callouts().map(strip)).toEqual([strip(c15)]);
      // The refused 5m reads are logged as HIDDEN signals of the 5m market only.
      const hidden = s.db.of('insertHidden').map(([h]) => h as { kind: string; reason: string });
      expect(hidden.some((h) => h.kind === '5m' && h.reason === 'grade')).toBe(true);
      s.runner.stop();
    } finally {
      config.gradesByKind = tuned.grades;
      config.minEdgeByKind = tuned.edge;
    }
  });
});

/** An hour of chop, then a sharp jump from 0:00 (30 s before the 5m burst is measured at 0:30). */
function burstUp(): Bar[] {
  const chop = makeBars({ n: 3600, drift: 0, buyShare: 0.5, seed: 11 });
  const end = chop[chop.length - 1]!;
  return [...chop, ...makeBars({ n: 300, drift: 3.0, buyShare: 0.7, seed: 12, volPerSec: 6, t0: end.t + 1, p0: end.c })];
}

/** burstUp's first minute up, then Bitcoin falls hard: the early-exit (SELL) fixture. */
function burstThenDrop(): Bar[] {
  const up = burstUp().filter((b) => b.t < OPEN + 60);
  const end = up[up.length - 1]!;
  return [...up, ...makeBars({ n: 240, drift: -6.0, buyShare: 0.3, seed: 13, volPerSec: 6, t0: end.t + 1, p0: end.c })];
}

describe('live 5m burst rule', () => {
  it('measures the burst once at 0:30 and publishes an A+ call its way', async () => {
    config.callRules = { ...liveRules };
    try {
      const bars = burstUp();
      expect(burstZ(bars.filter((b) => b.t <= OPEN + 30), 30, OPEN + 30)).toBeGreaterThan(2);
      const r = setup({});
      await r.play(bars, OPEN, OPEN + 60, r.fiveMinCalled);
      const call = r.callouts().find((c) => c.window.kind === '5m');
      expect(call).toMatchObject({ direction: 'UP', grade: 'A+', modelVersion: 'burst-z1' });
      expect(call!.burstZ).toBeGreaterThan(2);
      expect(call!.p).toBe(burstWinRate(call!.burstZ!));
      expect(call!.publishedSec).toBeGreaterThanOrEqual(OPEN + 30);
      expect(call!.publishedSec).toBeLessThanOrEqual(OPEN + 40);
      expect(r.logs.some((l) => /^burst btc-updown-5m-\d+: [\d.]+ normal minutes: UP call$/.test(l) && l.includes(`${OPEN}`))).toBe(true);
      r.runner.stop();
    } finally {
      config.callRules = { '5m': 'grades', '15m': 'grades' };
    }
  });

  it('SELL: a hard turn against the call at an exit mark sends one EXIT (stored, on the bus, logged)', async () => {
    config.callRules = { ...liveRules };
    try {
      const r = setup({});
      await r.play(burstThenDrop(), OPEN, OPEN + 150, () => r.msgs.some((m) => m.t === 'event' && m.type === 'EXIT'));
      const slug = `btc-updown-5m-${OPEN}`;
      const exits = r.msgs.filter((m) => m.t === 'event' && m.type === 'EXIT');
      expect(exits).toHaveLength(1);
      expect(exits[0]).toMatchObject({ callId: slug, type: 'EXIT' });
      expect((exits[0] as { ts?: number }).ts).toBeGreaterThanOrEqual(OPEN + 120);
      expect(r.db.of('insertEvent').filter(([, type]) => type === 'EXIT').map(([id]) => id)).toEqual([slug]);
      expect(r.logs.some((l) => l === `exit check ${slug} at 60s: hold`)).toBe(true);
      expect(r.logs.some((l) => l === `exit check ${slug} at 120s: SELL`)).toBe(true);
      r.runner.stop();
    } finally {
      config.callRules = { '5m': 'grades', '15m': 'grades' };
    }
  });

  it('no SELL while the call keeps going its way', async () => {
    config.callRules = { ...liveRules };
    try {
      const r = setup({});
      await r.play(burstUp(), OPEN, OPEN + 130);
      expect(r.callouts().some((c) => c.window.kind === '5m')).toBe(true);
      expect(r.msgs.filter((m) => m.t === 'event' && m.type === 'EXIT')).toEqual([]);
      r.runner.stop();
    } finally {
      config.callRules = { '5m': 'grades', '15m': 'grades' };
    }
  });

  it('a quiet market makes no 5m call', async () => {
    config.callRules = { ...liveRules };
    try {
      const r = setup({});
      await r.play(flat(3600), OPEN, OPEN + 60);
      expect(r.callouts().filter((c) => c.window.kind === '5m')).toEqual([]);
      r.runner.stop();
    } finally {
      config.callRules = { '5m': 'grades', '15m': 'grades' };
    }
  });
});
