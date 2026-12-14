import type { Bar } from '../types';
import { rolling, typical } from './util';

export function cci(bars: Bar[], n: number): number[] {
  const tp = bars.map(typical);
  return rolling(tp, n, (w) => {
    const m = w.reduce((a, b) => a + b, 0) / w.length;
    const md = w.reduce((a, b) => a + Math.abs(b - m), 0) / w.length;
    return md === 0 ? 0 : (w[w.length - 1]! - m) / (0.015 * md);
  });
}
