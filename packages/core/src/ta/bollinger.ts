import { nans, rolling } from './util';

export function bollinger(x: number[], n = 20, mult = 2): { mid: number[]; upper: number[]; lower: number[]; pctB: number[]; bandwidth: number[] } {
  const mid = rolling(x, n, (w) => w.reduce((a, b) => a + b, 0) / w.length);
  const sd = rolling(x, n, (w) => {
    const m = w.reduce((a, b) => a + b, 0) / w.length;
    return Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / w.length);
  });
  const upper = nans(x.length);
  const lower = nans(x.length);
  const pctB = nans(x.length);
  const bandwidth = nans(x.length);
  for (let i = 0; i < x.length; i++) {
    if (Number.isNaN(mid[i]!)) continue;
    upper[i] = mid[i]! + mult * sd[i]!;
    lower[i] = mid[i]! - mult * sd[i]!;
    const width = upper[i]! - lower[i]!;
    pctB[i] = width === 0 ? 0.5 : (x[i]! - lower[i]!) / width;
    bandwidth[i] = mid[i] === 0 ? NaN : width / mid[i]!;
  }
  return { mid, upper, lower, pctB, bandwidth };
}
