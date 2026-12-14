import type { Bar } from '../types';
import { rollMax, rollMin } from './util';

const mid = (bars: Bar[], n: number): number[] => {
  const hi = rollMax(bars, n, (b) => b.h);
  const lo = rollMin(bars, n, (b) => b.l);
  return hi.map((h, i) => (h + lo[i]!) / 2);
};

/** Ichimoku conversion (9) and base (26) lines. */
export function ichimoku(bars: Bar[], tenkanN = 9, kijunN = 26): { tenkan: number[]; kijun: number[] } {
  return { tenkan: mid(bars, tenkanN), kijun: mid(bars, kijunN) };
}
