import type { Bar } from '../types';
import { rollMax, rollMin } from './util';

/** Williams %R in [-100, 0]. */
export function willr(bars: Bar[], n: number): number[] {
  const hi = rollMax(bars, n, (b) => b.h);
  const lo = rollMin(bars, n, (b) => b.l);
  return bars.map((b, i) => (Number.isNaN(hi[i]!) ? NaN : hi[i] === lo[i] ? -50 : (-100 * (hi[i]! - b.c)) / (hi[i]! - lo[i]!)));
}
