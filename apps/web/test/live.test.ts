import { resample, type Bar, type MarketWindow, type PublishedCall } from '@dexup/core';
import { describe, expect, it } from 'vitest';
import type { ResultSummary, ServerMessage } from '../../engine/src/bus.ts';
import { outcomeWord } from '../src/lib/callCopy';
import { buildMarkers, CHART_COLORS, markersInRange, chartPalette, logicalForTime, markerText, toCandles, toVolume, withAlpha } from '../src/lib/chartData';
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
      { t: 'event', callId: w.slug, type: 'WARNING', value: 0.41 });
    const s = reduceLive(s0, snapshot({ calls: [{ call: call(w), public: true, events: [] }], results: [summary(w, 'LOSS')] }));
    expect(s.calls[0]?.outcome).toBe('LOSS');
    expect(s.events).toEqual([{ callId: w.slug, type: 'WARNING', value: 0.41 }]);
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
      calls: [{ call: call(w), public: true, events: [{ type: 'WARNING', value: 0.41, ts: T0 + 60 }, { type: 'LOCK_IN', value: 0.92, ts: T0 + 90 }] }],
    }));
    expect(selectLive(s, '5m').events).toEqual([
      { callId: w.slug, type: 'WARNING', value: 0.41 },
      { callId: w.slug, type: 'LOCK_IN', value: 0.92 },
    ]);
    // A live repeat of the same event is not doubled.
    expect(reduceLive(s, { t: 'event', callId: w.slug, type: 'WARNING', value: 0.4 }).events).toHaveLength(2);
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
      { t: 'event', callId: w5.slug, type: 'WARNING', value: 0.41 },
      { t: 'event', callId: w5.slug, type: 'WARNING', value: 0.40 });
    expect(selectLive(s, '5m').events).toEqual([{ callId: w5.slug, type: 'WARNING', value: 0.41 }]);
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

  it('marker text is the grade letter alone, settled or not (the result is the colour)', () => {
    expect(markerText('A+')).toBe('A+');
    expect(markerText('B')).toBe('B');
  });

  it('marker colour shows the result: win accent/up, loss down, pending and void muted', () => {
    const w = win('5m', T0);
    const colors = { up: '#aaa', down: '#bbb', muted: '#ccc' };
    const color = (outcome: 'WIN' | 'LOSS' | 'VOID' | null) =>
      buildMarkers([{ call: call(w, { publishedSec: T0 + 5 }), public: true, outcome }], [], 60, '5m', colors)[0]!;
    expect(color('WIN')).toMatchObject({ color: '#aaa', text: 'A+', shape: 'arrowUp' });
    expect(color('LOSS')).toMatchObject({ color: '#bbb', text: 'A+', shape: 'arrowUp' });
    expect(color(null).color).toBe('#ccc');
    expect(color('VOID').color).toBe('#ccc');
  });

  it('builds one ▲/▼ marker per call at its publish time, snapped to the candle', () => {
    const w5 = win('5m', T0);
    const old = win('15m', T0 - 900);
    const markers = buildMarkers(
      [{ call: call(w5, { publishedSec: T0 + 75 }), public: true, outcome: null }],
      [summary(old, 'LOSS'), summary(w5, 'WIN')], // w5's row must not duplicate the live call
      60,
      '5m',
    );
    expect(markers).toEqual([
      { id: w5.slug, time: T0 + 60, position: 'belowBar', shape: 'arrowUp', color: CHART_COLORS.up, text: 'A+' },
    ]);
    const all = buildMarkers([], [summary(old, 'LOSS')], 15, '15m');
    expect(all).toEqual([
      { id: old.slug, time: old.start + 30, position: 'aboveBar', shape: 'arrowDown', color: CHART_COLORS.down, text: 'B' },
    ]);
  });

  it('markers are sorted by time', () => {
    const a = win('5m', T0);
    const b = win('5m', T0 - 300);
    const m = buildMarkers([{ call: call(a), public: true, outcome: null }], [summary(b, 'WIN')], 60, '5m');
    expect(m.map((x) => x.time)).toEqual([...m.map((x) => x.time)].sort((x, y) => x - y));
  });

  it('markers outside the loaded candles are dropped, not snapped to the first one', () => {
    const bars = [bar(T0), bar(T0 + 60), bar(T0 + 120)];
    const mk = (time: number) => ({ id: String(time), time, position: 'belowBar' as const, shape: 'arrowUp' as const, color: '', text: '' });
    const kept = markersInRange([mk(T0 - 60), mk(T0), mk(T0 + 120), mk(T0 + 179), mk(T0 + 180)], bars, 60);
    expect(kept.map((m) => m.time)).toEqual([T0, T0 + 120, T0 + 179]);
    expect(markersInRange([mk(T0)], [], 60)).toEqual([]);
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
