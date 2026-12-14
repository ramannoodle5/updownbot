import { ema } from './ema';
import { nans } from './util';

/** True strength index: double-smoothed momentum / double-smoothed |momentum| * 100. */
export function tsi(x: number[], long = 25, short = 13): number[] {
  const m = nans(x.length);
  for (let i = 1; i < x.length; i++) m[i] = x[i]! - x[i - 1]!;
  const a = m.map(Math.abs);
  const num = ema(ema(m, long), short);
  const den = ema(ema(a, long), short);
  return num.map((v, i) => (Number.isNaN(v) || Number.isNaN(den[i]!) ? NaN : den[i] === 0 ? 0 : (100 * v) / den[i]!));
}
