import { describe, expect, it } from 'vitest';
import config from '../src/config';
import { FEATURE_NAMES, V0_MODEL, buildFeatures, computeVotes, parseModelSpec, predictRaw, predictUp } from '../src/model';
import { loadModel } from '../src/node';
import type { ModelSpec } from '../src/model';
import { buildContext } from '../src/indicators/context';
import { windowFor } from '../src/window';
import { contextFor, makeBars, scenario } from './fixtures';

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

  it('distZ positive above modelStrike; timeLeftFrac 1 at open, 0 at end', () => {
    const bars = makeBars({ n: 3600, drift: 0, buyShare: 0.5, seed: 5 });
    const mk = (nowSec: number, ptb: number) =>
      buildContext({ nowSec, window: windowFor('15m', nowSec - 1), modelStrike: ptb, bars1s: bars.filter((b) => b.t < nowSec), book: null, deriv: null });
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
    const upCtx = { ...up, modelStrike: up.bars1s[up.bars1s.length - 1]!.c - 40 };
    const dn = scenario(-1, 22);
    const dnCtx = { ...dn, modelStrike: dn.bars1s[dn.bars1s.length - 1]!.c + 40 };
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

  it('loadModel reads the committed trained model for each kind', () => {
    // The V0 fallback (no file) is covered in loadModel.test.ts.
    for (const kind of ['5m', '15m'] as const) {
      const m = loadModel(kind);
      expect(m.kind).toBe(kind);
      expect(m.version).toMatch(new RegExp(`^${kind}-\\d{8}$`));
      expect(m.weights).toHaveLength(FEATURE_NAMES.length);
      expect(() => parseModelSpec(m)).not.toThrow();
    }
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

  const F = (name: string, f: number[]) => f[FEATURE_NAMES.indexOf(name)]!;
  const ramp = (n: number, drift: number) => contextFor(makeBars({ n, drift, buyShare: 0.5, seed: 1, sigma: 0 }), null);
  const featsOf = (ctx: ReturnType<typeof ramp>) => buildFeatures(ctx, computeVotes(ctx));

  it('distZ clamps to +-6', () => {
    const ctx = ramp(3600, 0.1);
    expect(F('distZ', featsOf({ ...ctx, modelStrike: ctx.modelStrike - 1e6 }))).toBe(6);
    expect(F('distZ', featsOf({ ...ctx, modelStrike: ctx.modelStrike + 1e6 }))).toBe(-6);
  });

  it('distZ is 0 when atr1m is 0 or NaN', () => {
    const flat = contextFor(makeBars({ n: 3600, drift: 0, sigma: 0, buyShare: 0.5, seed: 1 }), null);
    expect(F('distZ', featsOf({ ...flat, modelStrike: flat.modelStrike - 50 }))).toBe(0);
    expect(F('ao', featsOf(flat))).toBe(0);
    const short = ramp(600, 0.1); // 10 1m bars -> atr14 NaN
    const f = featsOf({ ...short, modelStrike: short.modelStrike - 50 });
    expect(F('distZ', f)).toBe(0);
    expect(F('ao', f)).toBe(0);
    expect(f.every(Number.isFinite)).toBe(true);
  });

  it('oiPx follows price direction and is 0 with <6 1m bars', () => {
    const deriv = { oi: [100, 101], funding: 0, liqBuyUsd60s: 0, liqSellUsd60s: 0 };
    const up = ramp(3600, 0.5);
    const dn = ramp(3600, -0.5);
    expect(F('oiPx', featsOf({ ...up, deriv }))).toBeCloseTo(Math.tanh(0.01 / 0.002), 10);
    expect(F('oiPx', featsOf({ ...dn, deriv }))).toBeCloseTo(-Math.tanh(0.01 / 0.002), 10);
    expect(F('oiPx', featsOf({ ...ramp(300, 0.5), deriv }))).toBe(0);
  });

  it('tsi, ao, atrRegime value checks on linear ramps', () => {
    // constant per-bar momentum => tsi = 100 => 100/50 clamped to 1
    const up = featsOf(ramp(7200, 0.5));
    const dn = featsOf(ramp(7200, -0.5));
    expect(F('tsi', up)).toBe(1);
    expect(F('tsi', dn)).toBe(-1);
    // ramp slope s per 1m bar: ao = 14.5 s, ATR = s => tanh(14.5)
    expect(F('ao', up)).toBeCloseTo(Math.tanh(14.5), 8);
    expect(F('ao', dn)).toBeCloseTo(-Math.tanh(14.5), 8);
    // constant ATR => ratio 1 => 0
    expect(F('atrRegime', up)).toBeCloseTo(0, 8);
    // volatility step up at the end => strongly positive
    const lo = makeBars({ n: 7200, drift: 0.1, sigma: 0, buyShare: 0.5, seed: 1 });
    const e = lo[lo.length - 1]!;
    const hi = makeBars({ n: 1800, drift: 0.5, sigma: 0, buyShare: 0.5, seed: 2, t0: e.t + 1, p0: e.c });
    expect(F('atrRegime', featsOf(contextFor([...lo, ...hi], null)))).toBeGreaterThan(0.5);
  });

  it('isotonic clamps below x[0] and above x[last]', () => {
    const base = V0_MODEL('5m');
    const mk = (bias: number, x: number[]): ModelSpec => ({ ...base, weights: base.weights.map(() => 0), bias, calib: { x, y: [0.1, 0.5, 0.8] } });
    const f = feats();
    expect(predictUp(mk(-3, [0.2, 0.5, 0.9]), f)).toBe(0.1); // raw 0.047 < 0.2
    expect(predictUp(mk(5, [0, 0.5, 0.9]), f)).toBe(0.8); // raw 0.993 > 0.9
  });

  it('predictUp throws on feature/weights length mismatch', () => {
    expect(() => predictUp(V0_MODEL('5m'), feats().slice(1))).toThrow(/length/);
  });

  describe('parseModelSpec', () => {
    const good = () => JSON.parse(JSON.stringify(V0_MODEL('15m')));
    it('accepts a valid spec', () => {
      expect(parseModelSpec(good())).toEqual(V0_MODEL('15m'));
      expect(parseModelSpec({ ...good(), calib: { x: [0, 1], y: [0, 1] } }).calib).toEqual({ x: [0, 1], y: [0, 1] });
    });
    it('rejects bad input', () => {
      expect(() => parseModelSpec(null)).toThrow(/invalid model spec/);
      expect(() => parseModelSpec({ ...good(), weights: [1, 2] })).toThrow(/weights length/);
      expect(() => parseModelSpec({ ...good(), weights: good().weights.map((_: number, i: number) => (i ? 0 : NaN)) })).toThrow(/finite/);
      expect(() => parseModelSpec({ ...good(), bias: null })).toThrow(/bias/);
      expect(() => parseModelSpec({ ...good(), bias: Infinity })).toThrow(/bias/);
      expect(() => parseModelSpec({ ...good(), featureNames: [...FEATURE_NAMES].reverse() })).toThrow(/featureNames/);
      expect(() => parseModelSpec({ ...good(), calib: { x: [0, 1], y: [0] } })).toThrow(/calib/);
      expect(() => parseModelSpec({ ...good(), calib: { x: [0, 0.5, 0.4], y: [0, 0.5, 1] } })).toThrow(/calib\.x must be non-decreasing/);
      expect(() => parseModelSpec({ ...good(), calib: { x: [0, 0.5, 1], y: [0, 0.6, 0.5] } })).toThrow(/calib\.y must be non-decreasing/);
      expect(() => parseModelSpec({ ...good(), calib: { x: [0, 1], y: [-0.1, 0.5] } })).toThrow(/calib\.y must be in \[0, 1\]/);
      expect(() => parseModelSpec({ ...good(), calib: { x: [0, 1], y: [0.5, 1.2] } })).toThrow(/calib\.y must be in \[0, 1\]/);
      expect(() => parseModelSpec({ ...good(), calib: { x: [0, NaN], y: [0, 1] } })).toThrow(/calib/);
      expect(() => parseModelSpec({ ...good(), trainFrom: 20261201 })).toThrow(/trainFrom/);
      expect(() => parseModelSpec({ ...good(), trainTo: '12/01/2026' })).toThrow(/trainTo/);
    });
    it('accepts non-decreasing calib x (step knots) and keeps the optional training range', () => {
      const s = parseModelSpec({ ...good(), calib: { x: [0, 0.5, 0.5, 1], y: [0.1, 0.3, 0.6, 0.9] }, trainFrom: '2026-11-13', trainTo: '2026-12-12' });
      expect(s.calib).toEqual({ x: [0, 0.5, 0.5, 1], y: [0.1, 0.3, 0.6, 0.9] });
      expect(s).toMatchObject({ trainFrom: '2026-11-13', trainTo: '2026-12-12' });
      expect('trainFrom' in parseModelSpec(good())).toBe(false);
    });
  });

  describe('probability clamp (config.pClamp)', () => {
    const base = V0_MODEL('5m');
    const f = feats();
    const withBias = (bias: number, calib: ModelSpec['calib'] = null): ModelSpec => ({ ...base, weights: base.weights.map(() => 0), bias, calib });
    it('clamps uncalibrated output to [0.02, 0.98], while predictRaw stays unclamped', () => {
      expect(config.pClamp).toEqual({ lo: 0.02, hi: 0.98 });
      expect(predictUp(withBias(10), f)).toBe(0.98);
      expect(predictUp(withBias(-10), f)).toBe(0.02);
      expect(predictRaw(withBias(10), f)).toBeCloseTo(1 / (1 + Math.exp(-10)), 12);
      expect(predictRaw(withBias(10, { x: [0, 1], y: [0.2, 0.3] }), f)).toBeGreaterThan(0.99); // ignores calib
    });
    it('clamps calibrated output too', () => {
      expect(predictUp(withBias(3, { x: [0, 0.5, 0.9], y: [0, 0.5, 1] }), f)).toBe(0.98);
      expect(predictUp(withBias(-3, { x: [0.1, 0.5, 1], y: [0, 0.5, 1] }), f)).toBe(0.02);
      expect(predictUp(withBias(0, { x: [0, 1], y: [0, 1] }), f)).toBeCloseTo(0.5, 12);
    });
  });

  describe('modelStrike (the futures twap60 at the window start; never the displayed price to beat)', () => {
    it('distZ = (last bar close − modelStrike) scaled; the context has no other strike', () => {
      const ctx = scenario(1, 31);
      const iz = FEATURE_NAMES.indexOf('distZ');
      const last = ctx.bars1s[ctx.bars1s.length - 1]!.c;
      expect(feats({ ...ctx, modelStrike: last })[iz]).toBe(0);
      expect(feats({ ...ctx, modelStrike: last - 30 })[iz]).toBeGreaterThan(0);
      expect(feats({ ...ctx, modelStrike: last + 30 })[iz]).toBeLessThan(0);
      const built = buildContext({ nowSec: ctx.nowSec, window: ctx.window, modelStrike: last - 30, bars1s: ctx.bars1s, book: null, deriv: null });
      expect(built.modelStrike).toBe(last - 30);
      expect('priceToBeat' in built).toBe(false);
      expect('refClose' in built).toBe(false);
    });
  });
});
