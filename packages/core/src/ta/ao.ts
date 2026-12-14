import type { Bar } from '../types';
import { sma } from './sma';

/** Awesome oscillator: SMA5 - SMA34 of median price. */
export function ao(bars: Bar[]): number[] {
  const mp = bars.map((b) => (b.h + b.l) / 2);
  const f = sma(mp, 5);
  const s = sma(mp, 34);
  return mp.map((_, i) => f[i]! - s[i]!);
}
