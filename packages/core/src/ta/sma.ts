import { firstValid, nans, rolling } from './util';

export function sma(x: number[], n: number): number[] {
  return rolling(x, n, (w) => w.reduce((a, b) => a + b, 0) / w.length);
}

/** SMA that skips a NaN warm-up prefix on the input. */
export function smaValid(x: number[], n: number): number[] {
  const s = firstValid(x);
  return s < 0 ? nans(x.length) : [...nans(s), ...sma(x.slice(s), n)];
}
