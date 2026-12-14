import { nans } from './util';

/** Rate of change in percent over n bars. */
export function roc(x: number[], n: number): number[] {
  const out = nans(x.length);
  for (let i = n; i < x.length && n >= 1; i++) out[i] = x[i - n] === 0 ? NaN : (100 * (x[i]! - x[i - n]!)) / x[i - n]!;
  return out;
}
