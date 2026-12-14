import config from './config';
import { INDICATORS } from './indicators/registry';
import type { FeatureContext, Group } from './indicators/context';
import { atr, ao, sma, smaValid, tsi } from './ta';
import type { MarketKind } from './types';
import { windowLenSec } from './window';

const GROUPS: Group[] = ['flow', 'trend', 'momentum', 'vol'];
const EXTRAS = ['liqImb', 'oiPx', 'tsi', 'ao', 'atrRegime', 'fundingExt'];

export const FEATURE_NAMES: string[] = [
  ...INDICATORS.map((i) => i.id),
  ...GROUPS.map((g) => `g_${g}`),
  ...EXTRAS,
  'distZ',
  'timeLeftFrac',
  'distZxTime',
];

export interface ModelSpec {
  version: string;
  kind: MarketKind;
  featureNames: string[];
  weights: number[];
  bias: number;
  calib: { x: number[]; y: number[] } | null;
  /** First and last UTC date (YYYY-MM-DD) of the training data, when trained by the backtest. */
  trainFrom?: string;
  trainTo?: string;
}

const clamp = (v: number, lim = 1): number => (Number.isFinite(v) ? Math.max(-lim, Math.min(lim, v)) : 0);
const last = (a: number[]): number => (a.length ? a[a.length - 1]! : NaN);

export function computeVotes(ctx: FeatureContext): Record<string, number> {
  const out: Record<string, number> = {};
  for (const i of INDICATORS) {
    const v = i.vote(ctx);
    out[i.id] = Number.isFinite(v) ? v : 0;
  }
  return out;
}

export function buildFeatures(ctx: FeatureContext, votes: Record<string, number>): number[] {
  const f: Record<string, number> = {};
  for (const i of INDICATORS) f[i.id] = votes[i.id] ?? 0;
  for (const g of GROUPS) {
    const m = INDICATORS.filter((i) => i.group === g);
    f[`g_${g}`] = m.length ? m.reduce((s, i) => s + f[i.id]!, 0) / m.length : 0;
  }

  const d = ctx.deriv;
  const buy = d?.liqBuyUsd60s ?? 0;
  const sell = d?.liqSellUsd60s ?? 0;
  f.liqImb = buy + sell > 0 ? clamp((buy - sell) / (buy + sell)) : 0;

  const b1 = ctx.bars1m;
  const closes = b1.map((b) => b.c);
  const n = closes.length;
  const oi = d?.oi ?? [];
  let oiPx = 0;
  if (oi.length >= 2 && n >= 6 && oi[0]! !== 0) {
    const chg = oi[oi.length - 1]! / oi[0]! - 1;
    oiPx = Math.tanh(chg / 0.002) * Math.sign(closes[n - 1]! - closes[n - 6]!);
  }
  f.oiPx = clamp(oiPx);
  f.tsi = clamp(last(tsi(closes, 25, 13)) / 50);

  const atrSeries = atr(b1, 14);
  const atr1m = last(atrSeries);
  f.ao = Number.isFinite(atr1m) && atr1m > 0 ? clamp(Math.tanh(last(ao(b1)) / atr1m)) : 0;
  const base = last(smaValid(atrSeries, 100));
  f.atrRegime = Number.isFinite(atr1m) && base > 0 ? clamp(atr1m / base - 1) : 0;
  f.fundingExt = d ? clamp(-Math.tanh(d.funding / 0.0005)) : 0;

  const timeLeftSec = ctx.window.end - ctx.nowSec;
  // Trained on Binance-futures prices: live bar prices are futures prices while futures are fresh,
  // and modelStrike is the futures twap60 at the window start (never the Chainlink price to beat).
  const lastClose = ctx.bars1s.length ? ctx.bars1s[ctx.bars1s.length - 1]!.c : NaN;
  const distZ =
    Number.isFinite(atr1m) && atr1m > 0
      ? clamp((lastClose - ctx.modelStrike) / (atr1m * Math.sqrt(Math.max(timeLeftSec, 1) / 60)), 6)
      : 0;
  f.distZ = distZ;
  f.timeLeftFrac = clamp((ctx.window.end - ctx.nowSec) / windowLenSec(ctx.window.kind));
  f.distZxTime = clamp(distZ * f.timeLeftFrac!, 6);

  return FEATURE_NAMES.map((k) => (Number.isFinite(f[k]) ? f[k]! : 0));
}

export function V0_MODEL(kind: MarketKind): ModelSpec {
  const gw: Record<string, number> = { g_flow: 0.4, g_trend: 0.2, g_momentum: 0.2, g_vol: 0.2, distZ: 1.2 };
  return {
    version: `v0-${kind}`,
    kind,
    featureNames: [...FEATURE_NAMES],
    weights: FEATURE_NAMES.map((k) => gw[k] ?? 0),
    bias: 0,
    calib: null,
  };
}

const sigmoid = (z: number): number => 1 / (1 + Math.exp(-z));

function isotonic(calib: { x: number[]; y: number[] }, p: number): number {
  const { x, y } = calib;
  const m = x.length;
  if (m === 0) return p;
  if (p <= x[0]!) return y[0]!;
  if (p >= x[m - 1]!) return y[m - 1]!;
  let i = 1;
  while (x[i]! < p) i++;
  const span = x[i]! - x[i - 1]!;
  const w = span > 0 ? (p - x[i - 1]!) / span : 0;
  return y[i - 1]! + w * (y[i]! - y[i - 1]!);
}

/** The logistic output before calibration and clamping (for fitting calibration maps). */
export function predictRaw(spec: ModelSpec, features: number[]): number {
  if (
    spec.featureNames.length !== FEATURE_NAMES.length ||
    spec.featureNames.some((k, i) => k !== FEATURE_NAMES[i])
  ) {
    throw new Error('model featureNames do not match FEATURE_NAMES');
  }
  if (features.length !== spec.weights.length) throw new Error('feature vector length does not match weights');
  let z = spec.bias;
  for (let i = 0; i < features.length; i++) z += spec.weights[i]! * features[i]!;
  return sigmoid(z);
}

/** P(up): raw logistic, through the isotonic map if any, clamped into config.pClamp. */
export function predictUp(spec: ModelSpec, features: number[]): number {
  const raw = predictRaw(spec, features);
  const p = spec.calib ? isotonic(spec.calib, raw) : raw;
  return Math.min(config.pClamp.hi, Math.max(config.pClamp.lo, p));
}

/** Validates an untrusted model JSON object; throws a clear error when invalid. */
export function parseModelSpec(json: unknown): ModelSpec {
  const bad = (why: string): never => {
    throw new Error(`invalid model spec: ${why}`);
  };
  if (typeof json !== 'object' || json === null) return bad('not an object');
  const o = json as Record<string, unknown>;
  if (typeof o.version !== 'string') bad('version must be a string');
  if (o.kind !== '5m' && o.kind !== '15m') bad('kind must be "5m" or "15m"');
  if (!Array.isArray(o.featureNames) || !o.featureNames.every((k) => typeof k === 'string')) bad('featureNames must be a string array');
  const names = o.featureNames as string[];
  if (names.length !== FEATURE_NAMES.length || names.some((k, i) => k !== FEATURE_NAMES[i])) bad('featureNames do not match FEATURE_NAMES');
  if (!Array.isArray(o.weights) || o.weights.length !== names.length) bad('weights length must equal featureNames length');
  const w = o.weights as unknown[];
  if (!w.every((v) => typeof v === 'number' && Number.isFinite(v))) bad('weights must be finite numbers');
  if (typeof o.bias !== 'number' || !Number.isFinite(o.bias)) bad('bias must be a finite number');
  let calib: ModelSpec['calib'] = null;
  if (o.calib != null) {
    const c = o.calib as { x?: unknown; y?: unknown };
    const ok = (a: unknown): a is number[] => Array.isArray(a) && a.every((v) => typeof v === 'number' && Number.isFinite(v));
    if (!ok(c.x) || !ok(c.y) || c.x.length !== c.y.length || c.x.length === 0) bad('calib needs equal-length finite x and y arrays');
    const x = c.x as number[];
    const y = c.y as number[];
    if (x.some((v, i) => i > 0 && v < x[i - 1]!)) bad('calib.x must be non-decreasing');
    if (y.some((v) => v < 0 || v > 1)) bad('calib.y must be in [0, 1]');
    if (y.some((v, i) => i > 0 && v < y[i - 1]!)) bad('calib.y must be non-decreasing');
    calib = { x, y };
  }
  const spec: ModelSpec = { version: o.version as string, kind: o.kind as MarketKind, featureNames: names, weights: w as number[], bias: o.bias as number, calib };
  const isDate = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
  for (const k of ['trainFrom', 'trainTo'] as const) {
    if (o[k] === undefined) continue;
    if (!isDate(o[k])) bad(`${k} must be a YYYY-MM-DD string`);
    spec[k] = o[k] as string;
  }
  return spec;
}
