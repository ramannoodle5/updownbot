import type { Bar } from '../types';
import { nans, typical, volOf } from './util';

/** Money flow index; volume = buyVol + sellVol. */
export function mfi(bars: Bar[], n: number): number[] {
  const out = nans(bars.length);
  const tp = bars.map(typical);
  const pos = nans(bars.length);
  const neg = nans(bars.length);
  for (let i = 1; i < bars.length; i++) {
    const flow = tp[i]! * volOf(bars[i]!);
    pos[i] = tp[i]! > tp[i - 1]! ? flow : 0;
    neg[i] = tp[i]! < tp[i - 1]! ? flow : 0;
  }
  for (let i = n; i < bars.length && n >= 1; i++) {
    let p = 0;
    let q = 0;
    for (let j = i - n + 1; j <= i; j++) {
      p += pos[j]!;
      q += neg[j]!;
    }
    out[i] = q === 0 ? (p === 0 ? 50 : 100) : 100 - 100 / (1 + p / q);
  }
  return out;
}
