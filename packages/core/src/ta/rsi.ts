import { nans, wilder } from './util';

/** Wilder RSI. */
export function rsi(x: number[], n: number): number[] {
  const out = nans(x.length);
  if (x.length <= n || n < 1) return out;
  const gain = nans(x.length);
  const loss = nans(x.length);
  for (let i = 1; i < x.length; i++) {
    const d = x[i]! - x[i - 1]!;
    gain[i] = d > 0 ? d : 0;
    loss[i] = d < 0 ? -d : 0;
  }
  const ag = wilder(gain, n);
  const al = wilder(loss, n);
  for (let i = 0; i < x.length; i++) {
    if (Number.isNaN(ag[i]!) || Number.isNaN(al[i]!)) continue;
    if (al[i] === 0) out[i] = ag[i] === 0 ? 50 : 100;
    else out[i] = 100 - 100 / (1 + ag[i]! / al[i]!);
  }
  return out;
}
