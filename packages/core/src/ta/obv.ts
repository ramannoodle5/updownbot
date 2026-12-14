import type { Bar } from '../types';
import { volOf } from './util';

/** On-balance volume, starting at 0 on the first bar; volume = buyVol + sellVol. */
export function obv(bars: Bar[]): number[] {
  const out: number[] = [];
  let acc = 0;
  bars.forEach((b, i) => {
    if (i > 0) acc += b.c > bars[i - 1]!.c ? volOf(b) : b.c < bars[i - 1]!.c ? -volOf(b) : 0;
    out.push(acc);
  });
  return out;
}
