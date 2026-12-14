import type { Bar } from '../types';
import { ema } from './ema';
import { atr } from './atr';

/** Keltner channel: EMA(n) +/- mult * ATR(n). */
export function keltner(bars: Bar[], n = 20, mult = 2): { mid: number[]; upper: number[]; lower: number[] } {
  const mid = ema(bars.map((b) => b.c), n);
  const a = atr(bars, n);
  return { mid, upper: mid.map((m, i) => m + mult * a[i]!), lower: mid.map((m, i) => m - mult * a[i]!) };
}
