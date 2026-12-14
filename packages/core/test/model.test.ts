import { describe, expect, it } from 'vitest';
import { FEATURE_NAMES, V0_MODEL, buildFeatures, computeVotes, loadModel, predictUp } from '../src/model';
import type { ModelSpec } from '../src/model';
import { buildContext } from '../src/indicators/context';
import { windowFor } from '../src/window';
import { makeBars, scenario } from './fixtures';

const feats = (ctx = scenario(1, 11)) => buildFeatures(ctx, computeVotes(ctx));

describe('model', () => {
  it('FEATURE_NAMES length 44 and buildFeatures returns 44 finite numbers', () => {
    expect(FEATURE_NAMES).toHaveLength(44);
    for (const s of [1, -1, 0] as const) {
      const f = feats(scenario(s, 3));
      expect(f).toHaveLength(44);
      expect(f.every(Number.isFinite)).toBe(true);
    }
  });

  it('distZ positive above priceToBeat; timeLeftFrac 1 at open, 0 at end', () => {
    const bars = makeBars({ n: 3600, drift: 0, buyShare: 0.5, seed: 5 });
    const mk = (nowSec: number, ptb: number) =>
      buildContext({ nowSec, window: windowFor('15m', nowSec - 1), priceToBeat: ptb, bars1s: bars.filter((b) => b.t < nowSec), book: null, deriv: null });
    const iz = FEATURE_NAMES.indexOf('distZ');
    const it_ = FEATURE_NAMES.indexOf('timeLeftFrac');
    const last = bars[bars.length - 1]!;
    const ctx = mk(last.t + 1, last.c - 50);
    const f = feats(ctx);
    expect(f[iz]).toBeGreaterThan(0);
    expect(feats(mk(last.t + 1, last.c + 50))[iz]).toBeLessThan(0);
    const w = ctx.window;
    expect(feats({ ...ctx, nowSec: w.start })[it_]).toBe(1);
    expect(feats({ ...ctx, nowSec: w.end })[it_]).toBe(0);
  });

  it('V0 uptrend above price-to-beat > 0.6; downtrend below < 0.4', () => {
    const up = scenario(1, 21);
    const upCtx = { ...up, priceToBeat: up.bars1s[up.bars1s.length - 1]!.c - 40 };
    const dn = scenario(-1, 22);
    const dnCtx = { ...dn, priceToBeat: dn.bars1s[dn.bars1s.length - 1]!.c + 40 };
    const m = V0_MODEL('15m');
    expect(predictUp(m, feats(upCtx))).toBeGreaterThan(0.6);
    expect(predictUp(m, feats(dnCtx))).toBeLessThan(0.4);
  });

  it('calibration maps raw 0.75 to 0.65', () => {
    const base = V0_MODEL('5m');
    // bias only: sigmoid(ln 3) = 0.75
    const spec: ModelSpec = { ...base, weights: base.weights.map(() => 0), bias: Math.log(3), calib: { x: [0, 0.5, 1], y: [0.1, 0.5, 0.8] } };
    expect(predictUp(spec, feats())).toBeCloseTo(0.65, 10);
  });

  it('featureNames mismatch throws', () => {
    const spec = { ...V0_MODEL('5m'), featureNames: [...FEATURE_NAMES].reverse() };
    expect(() => predictUp(spec, feats())).toThrow();
  });

  it('loadModel falls back to V0 when no file exists', () => {
    const m = loadModel('5m');
    expect(m.version).toBe('v0-5m');
    expect(m.weights).toHaveLength(FEATURE_NAMES.length);
  });

  it('extras are 0 without deriv data', () => {
    const f = feats();
    for (const k of ['liqImb', 'oiPx', 'fundingExt']) expect(f[FEATURE_NAMES.indexOf(k)]).toBe(0);
  });

  it('deriv extras: liqImb, fundingExt contrarian, oiPx follows price', () => {
    const ctx = scenario(1, 9);
    const withDeriv = { ...ctx, deriv: { oi: [100, 101], funding: 0.001, liqBuyUsd60s: 300, liqSellUsd60s: 100 } };
    const f = feats(withDeriv);
    expect(f[FEATURE_NAMES.indexOf('liqImb')]).toBeCloseTo(0.5, 10);
    expect(f[FEATURE_NAMES.indexOf('fundingExt')]).toBeLessThan(-0.9);
    expect(f[FEATURE_NAMES.indexOf('oiPx')]).toBeGreaterThan(0.9);
  });
});
