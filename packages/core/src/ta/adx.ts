import type { Bar } from '../types';
import { nans, trueRange, wilder } from './util';

/** Wilder ADX with +DI / -DI. */
export function adx(bars: Bar[], n: number): { adx: number[]; pdi: number[]; mdi: number[] } {
  const len = bars.length;
  const pdi = nans(len);
  const mdi = nans(len);
  const dx = nans(len);
  if (len > n) {
    const pdm = nans(len);
    const mdm = nans(len);
    const tr = trueRange(bars);
    tr[0] = NaN;
    for (let i = 1; i < len; i++) {
      const up = bars[i]!.h - bars[i - 1]!.h;
      const dn = bars[i - 1]!.l - bars[i]!.l;
      pdm[i] = up > dn && up > 0 ? up : 0;
      mdm[i] = dn > up && dn > 0 ? dn : 0;
    }
    const str = wilder(tr, n);
    const sp = wilder(pdm, n);
    const sm = wilder(mdm, n);
    for (let i = 0; i < len; i++) {
      if (Number.isNaN(str[i]!)) continue;
      pdi[i] = str[i] === 0 ? 0 : (100 * sp[i]!) / str[i]!;
      mdi[i] = str[i] === 0 ? 0 : (100 * sm[i]!) / str[i]!;
      const s = pdi[i]! + mdi[i]!;
      dx[i] = s === 0 ? 0 : (100 * Math.abs(pdi[i]! - mdi[i]!)) / s;
    }
  }
  return { adx: wilder(dx, n), pdi, mdi };
}
