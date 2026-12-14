import { describe, expect, it } from 'vitest';
import { resample } from '../src/bars';
import { buildContext } from '../src/indicators/context';
import { WARMUP_GATE, warmupStatus } from '../src/warmup';
import { windowFor } from '../src/window';
import type { Bar } from '../src/types';
import { makeBars } from './fixtures';

const T0 = 1_765_584_000;
const ctxOf = (bars1s: Bar[], history?: Bar[]) => {
  const nowSec = bars1s.at(-1)!.t + 1;
  return buildContext({ nowSec, window: windowFor('5m', nowSec), modelStrike: 1, bars1s, book: null, deriv: null, bars1mHistory: history });
};

describe('warmupStatus (no calls until the context is like training)', () => {
  it('is ready with ≥ 900 1s bars (≥ 600 traded), ≥ 60 futures-consistent 1m bars and a computable ATR', () => {
    expect(WARMUP_GATE).toEqual({ min1s: 900, minTraded1s: 600, min1m: 60 });
    expect(warmupStatus(ctxOf(makeBars({ n: 3700, drift: 0, buyShare: 0.5, t0: T0, seed: 1 })))).toEqual({
      ready: true, missing: [], progress: { bars1s: 600, need1s: 600, bars1m: 60, need1m: 60 },
    });
  });

  it('a cold start is not ready: too few 1s bars, too few 1m bars, no ATR', () => {
    const s = warmupStatus(ctxOf(makeBars({ n: 300, drift: 0, buyShare: 0.5, t0: T0, seed: 1 })));
    expect(s.ready).toBe(false);
    expect(s.missing).toEqual(expect.arrayContaining(['1s bars 300/900', 'traded 1s bars 300/600', '1m bars 5/60', 'ATR']));
    // 300 bars, all traded: 0 of 600 (the 900-bar minimum binds), 5 of 60 minutes.
    expect(s.progress).toEqual({ bars1s: 0, need1s: 600, bars1m: 5, need1m: 60 });
  });

  it('progress reaches its needs exactly when the 1s and 1m conditions hold', () => {
    const at = (n: number) => warmupStatus(ctxOf(makeBars({ n, drift: 0, buyShare: 0.5, t0: T0, seed: 1 }))).progress;
    expect(at(600).bars1s).toBe(300);
    expect(at(899).bars1s).toBe(599);
    expect(at(900).bars1s).toBe(600);
    // A restart: plenty of stored (untraded) 1s bars, only the live ones count.
    const bars = makeBars({ n: 3700, drift: 0, buyShare: 0.5, t0: T0, seed: 1 }).map((b, i) => (i < 3400 ? { ...b, trades: 0 } : b));
    expect(warmupStatus(ctxOf(bars)).progress.bars1s).toBe(300);
  });

  it('flat-filled seconds do not count as traded', () => {
    const bars = makeBars({ n: 3700, drift: 0, buyShare: 0.5, t0: T0, seed: 1 }).map((b, i) => (i >= 3100 ? { ...b, trades: 0 } : b));
    expect(warmupStatus(ctxOf(bars)).missing).toEqual(['traded 1s bars 300/600']);
  });

  it('stored history counts toward the 1m minimum only when it has a taker split (Coinbase-filled minutes do not)', () => {
    const live = makeBars({ n: 1000, drift: 0, buyShare: 0.5, t0: T0 + 3600, seed: 2 });
    const hist = resample(makeBars({ n: 3600, drift: 0, buyShare: 0.5, t0: T0, seed: 3 }), 60);
    expect(warmupStatus(ctxOf(live, hist)).ready).toBe(true);
    const coinbase = hist.map((b) => ({ ...b, buyVol: 0, sellVol: 0 }));
    expect(warmupStatus(ctxOf(live, coinbase)).missing).toEqual(['1m bars 17/60']);
  });
});
