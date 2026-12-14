import type { Bar } from '../types';
import { trueRange, wilder } from './util';

/** Wilder ATR. */
export function atr(bars: Bar[], n: number): number[] {
  return wilder(trueRange(bars), n);
}
