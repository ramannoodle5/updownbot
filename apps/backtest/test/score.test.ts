import { type Bar, FEATURE_NAMES, type ModelSpec, V0_MODEL, buildContext, buildFeatures, computeVotes, evaluate, windowFor } from '@dexup/core';
import { describe, expect, it } from 'vitest';
import { scoreRow } from '../src/score';

function bars(n: number, seed: number, drift: number): Bar[] {
  let s = seed;
  const r = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  let p = 50000;
  const out: Bar[] = [];
  for (let i = 0; i < n; i++) {
    const o = p;
    p += (r() - 0.5 + drift) * 20;
    const buy = r() * 3 + drift * 10;
    const sell = r() * 3;
    out.push({
      t: 1797000000 + i, o, h: Math.max(o, p) + 1, l: Math.min(o, p) - 1, c: p,
      buyVol: buy, sellVol: sell, trades: 5, bigBuyVol: 0, bigSellVol: 0,
      venueDelta: { 'binance-fut': buy - sell, 'binance-spot': 0, coinbase: 0, bybit: 0 },
    });
  }
  return out;
}

describe('scoreRow', () => {
  const specs: ModelSpec[] = [
    V0_MODEL('5m'),
    { ...V0_MODEL('5m'), version: 'strong', weights: FEATURE_NAMES.map((_, i) => (i < 31 ? 0.25 : 0)), bias: 0.1 },
    { ...V0_MODEL('5m'), version: 'calib', calib: { x: [0.2, 0.5, 0.8], y: [0.1, 0.5, 0.95] } },
  ];
  for (const [seed, drift] of [[1, 0], [2, 0.3], [3, -0.3]] as const) {
    it(`matches core evaluate() from the stored feature row (seed ${seed})`, () => {
      const b = bars(18_200, seed, drift);
      const nowSec = b[b.length - 1]!.t + 1;
      const ctx = buildContext({ nowSec, window: windowFor('5m', nowSec - 30), modelStrike: b[b.length - 40]!.c, bars1s: b, book: null, deriv: null });
      const x = Float64Array.from(buildFeatures(ctx, computeVotes(ctx)));
      for (const spec of specs) {
        const ev = evaluate(ctx, spec);
        const s = scoreRow(spec, x);
        expect(s.pUp).toBeCloseTo(ev.pUp, 12);
        expect(s.direction).toBe(ev.direction);
        expect(s.p).toBeCloseTo(ev.p, 12);
        expect(s.agree).toBe(ev.agree);
        expect(s.grade).toBe(ev.grade);
      }
    });
  }
});
