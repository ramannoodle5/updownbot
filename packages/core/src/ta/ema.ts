import { firstValid, nans } from './util';

/** EMA seeded with the SMA of the first n valid values; NaN-prefixed input allowed. */
export function ema(x: number[], n: number): number[] {
  const out = nans(x.length);
  const start = firstValid(x);
  if (start < 0 || n < 1 || x.length - start < n) return out;
  let s = 0;
  for (let i = start; i < start + n; i++) s += x[i]!;
  let prev = s / n;
  out[start + n - 1] = prev;
  const k = 2 / (n + 1);
  for (let i = start + n; i < x.length; i++) {
    prev = x[i]! * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}
