import type { Bar } from '../types';
import { nans, rollMax, rollMin } from './util';
import { smaValid } from './sma';
import { rsi } from './rsi';

const pos = (v: number, lo: number, hi: number): number => (hi === lo ? 50 : (100 * (v - lo)) / (hi - lo));

/** %K over k bars, %D = SMA(d) of %K. */
export function stoch(bars: Bar[], k: number, d: number): { k: number[]; d: number[] } {
  const hi = rollMax(bars, k, (b) => b.h);
  const lo = rollMin(bars, k, (b) => b.l);
  const kk = bars.map((b, i) => (Number.isNaN(hi[i]!) ? NaN : pos(b.c, lo[i]!, hi[i]!)));
  return { k: kk, d: smaValid(kk, d) };
}

/** Stochastic RSI: stochastic of RSI over n, %K smoothed by k, %D by d. */
export function stochRsi(x: number[], n: number, k: number, d: number): { k: number[]; d: number[] } {
  const r = rsi(x, n);
  const raw = nans(x.length);
  for (let i = n * 2 - 1; i < x.length; i++) {
    const w = r.slice(i - n + 1, i + 1);
    raw[i] = pos(r[i]!, Math.min(...w), Math.max(...w));
  }
  const kk = smaValid(raw, k);
  return { k: kk, d: smaValid(kk, d) };
}
