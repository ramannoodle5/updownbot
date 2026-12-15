import { resample, type Bar, type MarketWindow, type PublishedCall } from '@dexup/core';
import { describe, expect, it } from 'vitest';
import type { ResultSummary, ServerMessage } from '../../engine/src/bus.ts';
import { outcomeWord } from '../src/lib/callCopy';
import { buildTrades, buyLabel, CHART_COLORS, chartPalette, exitCandle, logicalForTime, sellCandle, sellLabel, toCandles, toVolume, tradesInRange, withAlpha } from '../src/lib/chartData';
import { DEFAULT_LIVE_URL, liveUrl } from '../src/lib/liveUrl';
import { backoffMs, initialLive, reduceLive, selectLive, type LiveState } from '../src/lib/live';

const T0 = 1_800_000_000 - (1_800_000_000 % 900); // aligned to 15 min

const bar = (t: number, c = 100, over: Partial<Bar> = {}): Bar => ({
  t, o: c, h: c, l: c, c, buyVol: 1, sellVol: 0.5, trades: 2, bigBuyVol: 0, bigSellVol: 0,
  venueDelta: { 'binance-fut': 0.5, 'binance-spot': 0, coinbase: 0, bybit: 0 },
  ...over,
});

const win = (kind: '5m' | '15m', start: number): MarketWindow => ({
  kind, start, end: start + (kind === '5m' ? 300 : 900), slug: `btc-updown-${kind}-${start}`,
});

const call = (window: MarketWindow, over: Partial<PublishedCall> = {}): PublishedCall => ({
  id: window.slug, window, publishedSec: window.start + 20, direction: 'UP', grade: 'A+', p: 0.72, agree: 27,
  reasons: ['Heavy buying in the last minute', 'Price is above VWAP', 'RSI reclaimed 50'],
  askAtPublish: 0.55, maxPrice: 0.64, edge: 0.14, priceToBeat: 100_000, modelVersion: 'v1', votes: { cvd1m: 0.8 },
  ...over,
});

const summary = (w: MarketWindow, outcome: ResultSummary['outcome'], over: Partial<ResultSummary> = {}): ResultSummary => ({
  id: w.slug, kind: w.kind, slug: w.slug, windowStart: w.start, windowEnd: w.end, publishedSec: w.start + 30,
  direction: 'DOWN', grade: 'B', p: 0.6, askAtPublish: 0.5, entryFill: 0.51, priceToBeat: 99_000, outcome,
  pnlUsd: outcome === 'WIN' ? 90 : -100, public: true, ...over,
});

const seconds = (from: number, n: number, c = 100): Bar[] => Array.from({ length: n }, (_, i) => bar(from + i, c + i));

function snapshot(over: Partial<Extract<ServerMessage, { t: 'snapshot' }>> = {}): Extract<ServerMessage, { t: 'snapshot' }> {
  const bars1s = seconds(T0, 90);
  return {
    t: 'snapshot',
    windows: [
      { window: win('5m', T0), priceToBeat: 100_000, priceToBeatEst: true },
      { window: win('15m', T0), priceToBeat: 100_010, priceToBeatEst: false },
    ],
    calls: [],
    bars1s,
    bars1m: resample(bars1s, 60),
    results: [],
    healthy: true,
    ...over,
  };
}

const apply = (s: LiveState, ...msgs: ServerMessage[]): LiveState => msgs.reduce(reduceLive, s);

describe('reduceLive', () => {
  it('keeps the last 25 results per market, so a busy 5m market never pushes 15m results out', () => {
    const r5 = Array.from({ length: 25 }, (_, i) => summary(win('5m', T0 - 600 - i * 300), 'WIN', { id: `5m-${i}` }));
    const r15 = [summary(win('15m', T0 - 90_000), 'LOSS', { id: '15m-old' })];
    let s = reduceLive(initialLive, snapshot({ results: [...r5, ...r15] }));
    s = reduceLive(s, { t: 'result', callId: 'new', outcome: 'WIN', summary: summary(win('5m', T0 - 300), 'WIN', { id: 'new' }) });
    expect(s.results.filter((r) => r.kind === '5m')).toHaveLength(25);
    expect(s.results[0]!.id).toBe('new');
    expect(s.results.some((r) => r.id === '5m-24')).toBe(false); // oldest 5m dropped
    expect(s.results.some((r) => r.id === '15m-old')).toBe(true);
  });

  it('snapshot replaces state', () => {
    const w = win('5m', T0);
    const old = apply(initialLive, snapshot({ bars1s: seconds(T0 - 900, 30, 50), bars1m: [bar(T0 - 900, 50)] }),
      { t: 'callout', call: call(win('5m', T0 - 300)), public: true },
      { t: 'scan', kind: '5m', agree: 20, total: 31, direction: 'UP', grade: 'B', askUp: 0.5, askDown: 0.5 });
    const snap = snapshot({ calls: [{ call: call(w), public: true, events: [] }], results: [summary(win('5m', T0 - 600), 'WIN')], healthy: false });
    const s = reduceLive(old, snap);
    expect(s.ready).toBe(true);
    expect(s.bars1s).toEqual(snap.bars1s);
    expect(s.bars1m).toEqual(snap.bars1m);
    expect(s.bars15s).toEqual(resample(snap.bars1s, 15));
    expect(s.calls.map((c) => c.call.id)).toEqual([w.slug]);
    expect(s.results).toEqual(snap.results);
    expect(s.windows['5m']?.window).toEqual(w);
    expect(s.scan).toEqual({});
    expect(s.healthy).toBe(false);
    expect(initialLive.healthy).toBeNull(); // unknown until the first snapshot
    const v = selectLive(s, '5m');
    expect(v.priceToBeat).toBe(100_000);
    expect(v.priceToBeatEst).toBe(true);
    expect(selectLive(s, '15m').priceToBeatEst).toBe(false);
  });

  it('snapshot merges known outcomes into its calls and keeps events for calls it still has', () => {
    const w = win('5m', T0);
    const s0 = apply(initialLive, snapshot({ calls: [{ call: call(w), public: true, events: [] }] }),
      { t: 'event', callId: w.slug, type: 'LOCK_IN', value: 0.91 });
    const s = reduceLive(s0, snapshot({ calls: [{ call: call(w), public: true, events: [] }], results: [summary(w, 'LOSS')] }));
    expect(s.calls[0]?.outcome).toBe('LOSS');
    expect(s.events).toMatchObject([{ callId: w.slug, type: 'LOCK_IN', value: 0.91 }]);
  });

  it('bar appends and updates the last 1m candle', () => {
    let s = reduceLive(initialLive, snapshot()); // 1s bars T0..T0+89 → 1m candles T0 and T0+60 (partial)
    expect(s.bars1m).toHaveLength(2);
    s = reduceLive(s, { t: 'bar', kind: '1s', bar: bar(T0 + 90, 500, { h: 520, l: 90 }) });
    expect(s.bars1m).toHaveLength(2);
    const last = s.bars1m.at(-1)!;
    expect(last.t).toBe(T0 + 60);
    expect(last.o).toBe(160); // first 1s close of that minute
    expect(last.h).toBe(520);
    expect(last.l).toBe(90);
    expect(last.c).toBe(500);
    expect(last.buyVol).toBeCloseTo(31);
    expect(s.bars1s.at(-1)!.t).toBe(T0 + 90);

    s = reduceLive(s, { t: 'bar', kind: '1s', bar: bar(T0 + 120, 600) });
    expect(s.bars1m).toHaveLength(3);
    expect(s.bars1m.at(-1)).toMatchObject({ t: T0 + 120, o: 600, c: 600 });
    expect(s.bars15s.at(-1)).toMatchObject({ t: T0 + 120, c: 600 });

    // A replayed (old or duplicate) bar is ignored.
    const again = reduceLive(s, { t: 'bar', kind: '1s', bar: bar(T0 + 120, 1) });
    expect(again).toBe(s);
  });

  it('caps the bar history', () => {
    let s = reduceLive(initialLive, snapshot({ bars1s: [], bars1m: [] }));
    for (let i = 0; i < 2000; i++) s = reduceLive(s, { t: 'bar', kind: '1s', bar: bar(T0 + i) });
    expect(s.bars1s.length).toBeLessThanOrEqual(900);
    expect(s.bars1s.at(-1)!.t).toBe(T0 + 1999);
    expect(s.bars1m.at(-1)!.t).toBe(T0 + 1980);
  });

  it('callout sets activeCall for matching kind', () => {
    const w5 = win('5m', T0);
    const s = apply(initialLive, snapshot(), { t: 'callout', call: call(w5), public: true });
    expect(selectLive(s, '5m').activeCall?.call.id).toBe(w5.slug);
    expect(selectLive(s, '15m').activeCall).toBeNull();
    // The same call twice (e.g. after a snapshot) is kept once.
    const twice = reduceLive(s, { t: 'callout', call: call(w5), public: true });
    expect(twice.calls).toHaveLength(1);
  });

  it('a delayed callout from an old window is kept for markers but is never active', () => {
    const old = win('5m', T0 - 1200);
    const s = apply(initialLive, snapshot(), { t: 'callout', call: call(old), public: true });
    expect(s.calls).toHaveLength(1);
    expect(selectLive(s, '5m').activeCall).toBeNull();
  });

  it('window message clears activeCall from previous window', () => {
    const w5 = win('5m', T0);
    let s = apply(initialLive, snapshot(), { t: 'callout', call: call(w5), public: true },
      { t: 'event', callId: w5.slug, type: 'LOCK_IN', value: 0.91 });
    expect(selectLive(s, '5m').events).toHaveLength(1);
    s = reduceLive(s, { t: 'window', window: win('5m', T0 + 300), priceToBeat: 100_500, priceToBeatEst: false });
    const v = selectLive(s, '5m');
    expect(v.activeCall).toBeNull();
    expect(v.events).toEqual([]);
    expect(v.window?.start).toBe(T0 + 300);
    expect(v.priceToBeat).toBe(100_500);
    expect(s.calls).toHaveLength(1); // still drawn as a marker
  });

  it("a call shows Polymarket's official price to beat once it is out (window message, snapshot, or a call after it)", () => {
    const w5 = win('5m', T0);
    let s = apply(initialLive, snapshot(), { t: 'callout', call: call(w5, { priceToBeat: 100_015 }), public: true });
    expect(selectLive(s, '5m').activeCall!.call.priceToBeat).toBe(100_015); // still the estimate
    s = reduceLive(s, { t: 'window', window: w5, priceToBeat: 100_000.5, priceToBeatEst: false });
    expect(selectLive(s, '5m').activeCall!.call.priceToBeat).toBe(100_000.5);
    // An estimate never overwrites the call; another window's official price never touches it.
    const est = apply(initialLive, snapshot(), { t: 'callout', call: call(w5, { priceToBeat: 100_015 }), public: true },
      { t: 'window', window: w5, priceToBeat: 99_999, priceToBeatEst: true });
    expect(selectLive(est, '5m').activeCall!.call.priceToBeat).toBe(100_015);
    const w15 = win('15m', T0);
    const snap = apply(initialLive, snapshot({ calls: [{ call: call(w15, { priceToBeat: 100_030 }), public: true, events: [] }] }));
    expect(snap.calls[0]!.call.priceToBeat).toBe(100_010); // the snapshot's 15m price is official
    const after = apply(initialLive, snapshot(), { t: 'callout', call: call(w15, { priceToBeat: 100_030 }), public: true });
    expect(after.calls[0]!.call.priceToBeat).toBe(100_010);
  });

  it('result marks the matching call', () => {
    const w5 = win('5m', T0);
    let s = apply(initialLive, snapshot(), { t: 'callout', call: call(w5), public: true });
    s = reduceLive(s, { t: 'result', callId: w5.slug, outcome: 'WIN' });
    expect(s.calls[0]?.outcome).toBe('WIN');
    expect(s.results[0]).toMatchObject({ id: w5.slug, kind: '5m', grade: 'A+', direction: 'UP', outcome: 'WIN', public: true });
    // A repeated result does not add a second row.
    expect(reduceLive(s, { t: 'result', callId: w5.slug, outcome: 'WIN' }).results).toHaveLength(1);
  });

  it('a live result records when it arrived (for the few-seconds result card); a snapshot outcome does not', () => {
    const w = win('5m', T0);
    const s = apply(initialLive, snapshot(), { t: 'callout', call: call(w), public: true });
    const got = reduceLive(s, { t: 'result', callId: w.slug, outcome: 'LOSS', receivedMs: 123_000 });
    expect(got.calls[0]).toMatchObject({ outcome: 'LOSS', outcomeMs: 123_000 });
    const snap = apply(initialLive, snapshot({ calls: [{ call: call(w), public: true, events: [] }], results: [summary(w, 'WIN')] }));
    expect(snap.calls[0]!.outcome).toBe('WIN');
    expect(snap.calls[0]!.outcomeMs).toBeUndefined();
  });

  it('callByKind: each market with a call for its current window, for the tabs', () => {
    const s = apply(initialLive, snapshot(), { t: 'callout', call: call(win('15m', T0), { direction: 'DOWN' }), public: true },
      { t: 'callout', call: call(win('5m', T0 - 300)), public: true });
    expect(selectLive(s, '5m').callByKind).toEqual({ '15m': 'DOWN' });
  });

  it('snapshot events bring back the banners after a reload or reconnect', () => {
    const w = win('5m', T0);
    const s = reduceLive(initialLive, snapshot({
      calls: [{ call: call(w), public: true, events: [{ type: 'LOCK_IN', value: 0.92, ts: T0 + 90 }] }],
    }));
    expect(selectLive(s, '5m').events).toEqual([{ callId: w.slug, type: 'LOCK_IN', value: 0.92, ts: T0 + 90 }]);
    // A live repeat of the same event is not doubled.
    expect(reduceLive(s, { t: 'event', callId: w.slug, type: 'LOCK_IN', value: 0.93 }).events).toHaveLength(1);
  });

  it('ended unresolved calls from the snapshot get their result', () => {
    const ended = win('5m', T0 - 300);
    const s = apply(initialLive, snapshot({ calls: [{ call: call(ended), public: true, events: [] }] }),
      { t: 'result', callId: ended.slug, outcome: 'LOSS' });
    expect(s.calls[0]?.outcome).toBe('LOSS');
    expect(s.results.map((r) => r.id)).toEqual([ended.slug]);
  });

  it('result for an unknown call is added from its summary; without one it is ignored', () => {
    const s = reduceLive(initialLive, snapshot());
    expect(reduceLive(s, { t: 'result', callId: 'nope', outcome: 'WIN' })).toBe(s);
    const w = win('15m', T0 - 1800);
    const r = summary(w, 'WIN');
    const s2 = reduceLive(s, { t: 'result', callId: w.slug, outcome: 'WIN', summary: r });
    expect(s2.results).toEqual([r]);
    expect(reduceLive(s2, { t: 'result', callId: w.slug, outcome: 'WIN', summary: r }).results).toHaveLength(1);
  });

  it('a window message older than the current window is ignored', () => {
    const s = reduceLive(initialLive, snapshot());
    expect(reduceLive(s, { t: 'window', window: win('5m', T0 - 300), priceToBeat: 1, priceToBeatEst: false })).toBe(s);
    const same = reduceLive(s, { t: 'window', window: win('5m', T0), priceToBeat: 100_001, priceToBeatEst: false });
    expect(selectLive(same, '5m').priceToBeat).toBe(100_001); // same window: a price-to-beat update
  });

  it('scan records when it arrived', () => {
    const s = reduceLive(initialLive, { t: 'scan', kind: '5m', agree: 1, total: 31, direction: 'UP', grade: 'C', askUp: 0.5, askDown: 0.5, receivedMs: 1234 });
    expect(selectLive(s, '5m').scan?.receivedMs).toBe(1234);
  });

  it('events are kept once per call and type', () => {
    const w5 = win('5m', T0);
    const s = apply(initialLive, snapshot(), { t: 'callout', call: call(w5), public: true },
      { t: 'event', callId: w5.slug, type: 'LOCK_IN', value: 0.91 },
      { t: 'event', callId: w5.slug, type: 'LOCK_IN', value: 0.93 });
    expect(selectLive(s, '5m').events).toMatchObject([{ callId: w5.slug, type: 'LOCK_IN', value: 0.91 }]);
  });

  it('plan, health and scan', () => {
    let s = apply(initialLive, { t: 'plan', plan: 'pro' }, snapshot(),
      { t: 'scan', kind: '15m', agree: 19, total: 31, direction: 'DOWN', grade: 'B', askUp: 0.4, askDown: 0.62 },
      { t: 'health', healthy: false });
    expect(selectLive(s, '15m').scan).toMatchObject({ agree: 19, direction: 'DOWN', askDown: 0.62 });
    expect(selectLive(s, '5m').scan).toBeNull();
    expect(selectLive(s, '5m').plan).toBe('pro');
    expect(s.healthy).toBe(false);
    // A downgrade drops the live scan at once.
    s = reduceLive(s, { t: 'plan', plan: 'free' });
    expect(s.plan).toBe('free');
    s = reduceLive(s, { t: 'plan', plan: 'none' });
    expect(s.plan).toBe('none');
    expect(selectLive(s, '15m').scan).toBeNull();
  });
});

describe('backoffMs', () => {
  it('doubles from 1 s, caps at 30 s, adds up to 30% jitter', () => {
    expect(backoffMs(0, 0)).toBe(1000);
    expect(backoffMs(1, 0)).toBe(2000);
    expect(backoffMs(3, 0)).toBe(8000);
    expect(backoffMs(20, 0)).toBe(30_000);
    expect(backoffMs(0, 1)).toBe(1300);
  });
});

describe('chart data', () => {
  it('candles and buy-up / sell-down volume', () => {
    const b = bar(T0, 100, { o: 99, h: 101, l: 98, buyVol: 3, sellVol: 2 });
    expect(toCandles([b])).toEqual([{ time: T0, open: 99, high: 101, low: 98, close: 100 }]);
    const v = toVolume([b]);
    expect(v.buy).toEqual([{ time: T0, value: 3 }]);
    expect(v.sell).toEqual([{ time: T0, value: -2 }]);
  });

  it('a VOID pays 50¢ a share, it is not a refund', () => {
    expect(outcomeWord('VOID')).toBe('Void (paid 50¢ a share)');
  });

  it('trade labels: BUY with the price paid, SELL time while open, then SELL with the result, or the early SELL price', () => {
    expect(buyLabel({ direction: 'UP', entry: 0.62 })).toBe('BUY UP 62¢');
    const t = { endSec: Date.UTC(2026, 11, 15, 5, 25) / 1000, entry: 0.62, exit: null };
    expect(sellLabel({ ...t, outcome: null }, 'UTC')).toBe('SELL 5:25 AM');
    expect(sellLabel({ ...t, outcome: 'WIN' })).toBe('SELL · WON');
    expect(sellLabel({ ...t, outcome: 'LOSS' })).toBe('SELL · LOST');
    expect(sellLabel({ ...t, outcome: 'VOID' })).toBe('SELL · VOID');
    // No percent anywhere on the chart.
    expect(sellLabel({ ...t, outcome: 'WIN' })).not.toMatch(/%/);
    // Sold early: the price it sold at, whatever the result.
    expect(sellLabel({ ...t, outcome: 'WIN', exit: { ts: 1, value: 0.41 } })).toBe('SELL 41¢');
    expect(sellLabel({ ...t, outcome: null, exit: { ts: 1, value: 0 } })).toBe('SELL');
  });

  it('a settled trade exits on the window\'s last candle', () => {
    expect(exitCandle(1_800, 60)).toBe(1_740);
    expect(exitCandle(1_800, 1)).toBe(1_799);
    expect(exitCandle(1_800, 3_600)).toBe(0);
  });

  it('builds one trade per A+ call of this market: entry = 10 s fill, else the ask; the live call wins over its row', () => {
    const w5 = win('5m', T0);
    const old = win('5m', T0 - 300);
    const oldB = win('5m', T0 - 600);
    const other = win('15m', T0 - 900);
    const trades = buildTrades(
      [{ call: call(w5, { publishedSec: T0 + 31 }), public: true, outcome: null }],
      [
        summary(w5, 'WIN', { grade: 'A+' }), // w5's row must not duplicate the live call
        summary(old, 'LOSS', { grade: 'A+', entryFill: 0.7 }),
        summary(oldB, 'WIN'), // grade B: never shown
        summary(other, 'WIN', { grade: 'A+' }), // the other market
      ],
      '5m',
    );
    expect(trades).toEqual([
      { id: old.slug, direction: 'DOWN', entrySec: old.start + 30, endSec: old.end, priceToBeat: 99_000, entry: 0.7, outcome: 'LOSS', exit: null },
      { id: w5.slug, direction: 'UP', entrySec: T0 + 31, endSec: w5.end, priceToBeat: 100_000, entry: 0.51, outcome: 'WIN', exit: null },
    ]);
    const fresh = buildTrades([{ call: call(w5), public: true, outcome: null }], [], '5m');
    expect(fresh[0]).toMatchObject({ entry: 0.55, outcome: null, exit: null });
  });

  it('an early SELL comes from the stored result, or from the live EXIT event (a lock-in is not an exit)', () => {
    const w5 = win('5m', T0);
    const old = win('5m', T0 - 300);
    const trades = buildTrades(
      [{ call: call(w5), public: true, outcome: null }],
      [{ ...summary(old, 'LOSS', { grade: 'A+' }), exit: { ts: old.start + 120, value: 0.38 } }],
      '5m',
      [{ callId: w5.slug, type: 'LOCK_IN', value: 0.9, ts: T0 + 100 }, { callId: w5.slug, type: 'EXIT', value: 0.41, ts: T0 + 120 }],
    );
    expect(trades.map((t) => t.exit)).toEqual([{ ts: old.start + 120, value: 0.38 }, { ts: T0 + 120, value: 0.41 }]);
  });

  it('trades outside the loaded candles are dropped', () => {
    const bars = [bar(T0), bar(T0 + 60), bar(T0 + 120)];
    const tr = (entrySec: number) => ({ id: String(entrySec), direction: 'UP' as const, entrySec, endSec: entrySec + 300, priceToBeat: 1, entry: 0.5, outcome: null, exit: null });
    const kept = tradesInRange([tr(T0 - 60), tr(T0), tr(T0 + 120), tr(T0 + 179), tr(T0 + 180)], bars, 60);
    expect(kept.map((m) => m.entrySec)).toEqual([T0, T0 + 120, T0 + 179]);
    expect(tradesInRange([tr(T0)], [], 60)).toEqual([]);
  });

  it('logicalForTime finds bars and extrapolates past either end', () => {
    const bars = [bar(T0), bar(T0 + 60), bar(T0 + 120)];
    expect(logicalForTime(bars, T0 + 60, 60)).toBe(1);
    expect(logicalForTime(bars, T0 + 90, 60)).toBe(1.5);
    expect(logicalForTime(bars, T0 + 300, 60)).toBe(5);
    expect(logicalForTime(bars, T0 - 120, 60)).toBe(-2);
    expect(logicalForTime([], T0, 60)).toBeNull();
  });
});

describe('theme and config', () => {
  it('chart colors come from the theme tokens, with spec fallbacks', () => {
    const p = chartPalette((v) => (v === '--color-accent' ? ' #7c3aed ' : ''));
    expect(p.upSolid).toBe('#7c3aed');
    expect(p.down).toBe(CHART_COLORS.down);
    expect(withAlpha('#8b5cf6', 0.5)).toBe('rgba(139, 92, 246, 0.5)');
    expect(withAlpha('#fff', 1)).toBe('rgba(255, 255, 255, 1)');
    expect(withAlpha('rgb(1 2 3)', 0.5)).toBe('rgb(1 2 3)');
  });

  it('gateway URL comes from NEXT_PUBLIC_LIVE_URL, defaulting to the engine port', () => {
    expect(liveUrl({})).toBe(DEFAULT_LIVE_URL);
    expect(DEFAULT_LIVE_URL).toBe('ws://localhost:8080/live');
    expect(liveUrl({ NEXT_PUBLIC_LIVE_URL: 'wss://live.dexup.example/live' })).toBe('wss://live.dexup.example/live');
    expect(liveUrl({ NEXT_PUBLIC_LIVE_URL: 'javascript:alert(1)' })).toBe(DEFAULT_LIVE_URL);
  });
});

describe('burst slider in the live view', () => {
  it('5m burst calls and results below the slider are left out; 15m and sizeless calls stay', () => {
    const w5 = win('5m', T0), w15 = win('15m', T0), old = win('5m', T0 - 300), older = win('5m', T0 - 600);
    const s = reduceLive(initialLive, snapshot({
      calls: [
        { call: call(w5, { burstZ: 1.3 }), public: true, events: [] },
        { call: call(w15), public: true, events: [] },
      ],
      results: [summary(old, 'WIN', { burstZ: 2.6 }), summary(older, 'LOSS', { burstZ: 1.1 })],
    }));
    const all = selectLive(s, '5m', 1);
    expect(all.activeCall?.call.id).toBe(w5.slug);
    expect(all.results.map((r) => r.id)).toEqual([old.slug, older.slug]);
    const strict = selectLive(s, '5m', 2.5);
    expect(strict.activeCall).toBeNull();
    expect(strict.callByKind).toEqual({ '15m': 'UP' });
    expect(strict.calls.map((c) => c.call.id)).toEqual([w15.slug]);
    expect(strict.results.map((r) => r.id)).toEqual([old.slug]);
    expect(selectLive(s, '15m', 2.5).activeCall?.call.id).toBe(w15.slug);
  });
});

describe('sellCandle: where the SELL goes', () => {
  const end = T0 + 300;
  const t = { endSec: end, outcome: null, exit: null } as const;
  it('none while the window is still open', () => {
    expect(sellCandle(t, 60, end - 60)).toBeNull();
  });
  it('at the last candle of the window as soon as it closes, before Polymarket posts the result', () => {
    expect(sellCandle(t, 60, end)).toBe(end - 60);
    expect(sellCandle(t, 1, end)).toBe(end - 1);
    expect(sellCandle({ ...t, outcome: 'LOSS' }, 60, null)).toBe(end - 60);
  });
  it('an early sell: its own candle', () => {
    expect(sellCandle({ ...t, exit: { ts: T0 + 130, value: 0.4 } }, 60, end - 120)).toBe(T0 + 120);
  });
});
