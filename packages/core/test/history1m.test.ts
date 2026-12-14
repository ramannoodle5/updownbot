import { describe, expect, it } from 'vitest';
import { resample, withHistory1m } from '../src/bars';
import { buildContext } from '../src/indicators/context';
import { INDICATORS } from '../src/indicators/registry';
import { buildFeatures, computeVotes } from '../src/model';
import { windowFor } from '../src/window';
import type { Bar } from '../src/types';
import { makeBars } from './fixtures';

const T0 = 1_765_584_000; // a minute boundary
const bar = (t: number, c: number): Bar => ({
  t, o: c, h: c, l: c, c, buyVol: 1, sellVol: 1, trades: 0, bigBuyVol: 0, bigSellVol: 0,
  venueDelta: { 'binance-fut': 0, 'binance-spot': 0, coinbase: 0, bybit: 0 },
});

/** Indicators computed on 1-minute bars: blind for hours after a restart without stored history. */
const ON_1M = ['ema50Pos', 'macdHist', 'adxDmi', 'ichimoku', 'rsi14', 'cci', 'roc', 'mfi', 'keltnerPos', 'donchianBreak'];

describe('withHistory1m', () => {
  it('returns the live minutes unchanged when there is no history', () => {
    const live = [bar(T0, 1), bar(T0 + 60, 2)];
    expect(withHistory1m([], live, T0, T0 + 90)).toBe(live);
  });

  it('puts stored minutes before the live ones, live minutes winning on the same minute', () => {
    const hist = [bar(T0, 10), bar(T0 + 60, 11), bar(T0 + 120, 12)];
    const live = [bar(T0 + 120, 99), bar(T0 + 180, 100)];
    const out = withHistory1m(hist, live, T0 + 120, T0 + 200);
    expect(out.map((b) => [b.t, b.c])).toEqual([[T0, 10], [T0 + 60, 11], [T0 + 120, 99], [T0 + 180, 100]]);
  });

  it('keeps the stored minute when the first live minute only saw part of it', () => {
    const hist = [bar(T0, 10), bar(T0 + 60, 11)];
    const live = [bar(T0 + 60, 50), bar(T0 + 120, 51)];
    // live 1s bars start at T0+95: the live T0+60 minute is missing its first 35 seconds.
    const out = withHistory1m(hist, live, T0 + 95, T0 + 150);
    expect(out.map((b) => b.c)).toEqual([10, 11, 51]);
  });

  it('never uses a stored minute that had not closed by nowSec (no lookahead)', () => {
    const hist = [bar(T0, 10), bar(T0 + 60, 11)];
    expect(withHistory1m(hist, [], null, T0 + 100).map((b) => b.t)).toEqual([T0]);
  });

  it('keeps the newest 300 minutes (more only when live alone has more)', () => {
    const hist = Array.from({ length: 400 }, (_, i) => bar(T0 + i * 60, i));
    const live = [bar(T0 + 400 * 60, 1)];
    const out = withHistory1m(hist, live, T0 + 400 * 60, T0 + 400 * 60 + 5);
    expect(out).toHaveLength(300);
    expect(out.at(-1)!.t).toBe(T0 + 400 * 60);
    const longLive = Array.from({ length: 310 }, (_, i) => bar(T0 + i * 60, i));
    expect(withHistory1m(hist.slice(0, 5), longLive, T0, T0 + 310 * 60)).toHaveLength(310);
  });
});

describe('buildContext with stored 1m history', () => {
  // Five hours of history, then the engine restarts and has only 61 live seconds.
  const all = makeBars({ n: 300 * 60 + 70, drift: 0.4, buyShare: 0.6, seed: 7, t0: T0 });
  const history = resample(all.slice(0, 300 * 60), 60);
  const live1s = all.slice(300 * 60 + 9); // starts 9 s into a minute
  const nowSec = live1s.at(-1)!.t + 1;
  const window = windowFor('5m', nowSec);
  const base = { nowSec, window, priceToBeat: live1s[0]!.o, bars1s: live1s, book: null, deriv: null };

  it('is blind on 1m indicators from 1s bars alone', () => {
    const votes = computeVotes(buildContext(base));
    expect(ON_1M.filter((id) => votes[id] !== 0).length).toBeLessThan(ON_1M.length);
  });

  it('gives every 1m indicator a vote a minute after a restart', () => {
    const ctx = buildContext({ ...base, bars1mHistory: history });
    expect(ctx.bars1m.length).toBe(300);
    expect(ctx.bars1m.at(-1)!.t).toBe(Math.floor((nowSec - 1) / 60) * 60);
    const votes = computeVotes(ctx);
    expect(Object.keys(votes)).toHaveLength(INDICATORS.length);
    for (const id of ON_1M) expect(votes[id], id).not.toBe(0);
    expect(buildFeatures(ctx, votes).every(Number.isFinite)).toBe(true);
  });

  it('matches the all-live context once the stored minutes equal the live ones', () => {
    const full = all.slice(0, 300 * 60 + 60);
    const now = full.at(-1)!.t + 1;
    const w = windowFor('5m', now);
    const live = buildContext({ nowSec: now, window: w, priceToBeat: 1, bars1s: full, book: null, deriv: null });
    const mixed = buildContext({
      nowSec: now, window: w, priceToBeat: 1, bars1s: full.slice(-120), book: null, deriv: null,
      bars1mHistory: resample(full, 60),
    });
    expect(mixed.bars1m.slice(-300)).toEqual(live.bars1m.slice(-300));
  });
});
