import type { Bar } from '../types';
import { rollMax, rollMin } from './util';

export function donchian(bars: Bar[], n: number): { upper: number[]; lower: number[] } {
  return { upper: rollMax(bars, n, (b) => b.h), lower: rollMin(bars, n, (b) => b.l) };
}
