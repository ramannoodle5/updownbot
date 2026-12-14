import { rolling } from './util';

/** (x - mean) / population stdev over the last n values; 0 when stdev is 0. */
export function zscore(x: number[], n: number): number[] {
  return rolling(x, n, (w) => {
    const m = w.reduce((a, b) => a + b, 0) / w.length;
    const sd = Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / w.length);
    return sd === 0 ? 0 : (w[w.length - 1]! - m) / sd;
  });
}
