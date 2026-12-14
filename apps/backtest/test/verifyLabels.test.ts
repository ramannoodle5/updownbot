import type { Bar } from '@dexup/core';
import { describe, expect, it } from 'vitest';
import { windowLabels } from '../src/dataset';
import { formatVerify, verifyLabels } from '../src/verifyLabels';
import { gammaItem, stubFetch } from './stubFetch';

const B0 = 1797112800 - 120;

function bars(n: number): Bar[] {
  let s = 9;
  const r = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  let p = 47000;
  return Array.from({ length: n }, (_, i) => {
    p += (r() - 0.5) * 30;
    return {
      t: B0 + i, o: p, h: p, l: p, c: p, buyVol: 1, sellVol: 1, trades: 2, bigBuyVol: 0, bigSellVol: 0,
      venueDelta: { 'binance-fut': 0, 'binance-spot': 0, coinbase: 0, bybit: 0 },
    };
  });
}

describe('verifyLabels', () => {
  const b = bars(120 + 6 * 300);
  const ours = windowLabels([b], '5m');

  it('compares our twap60 labels with Gamma outcomes and reports the agreement %', async () => {
    expect(ours).toHaveLength(6);
    const flip = ours[1]!.slug;
    const voided = ours[2]!.slug;
    const missing = ours[3]!.slug;
    const f = stubFetch((u) => {
      const slug = u.searchParams.get('slug')!;
      const l = ours.find((o) => o.slug === slug)!;
      if (slug === missing) return { body: [] };
      if (slug === voided) return { body: [gammaItem(slug, 'VOID')] };
      const up = slug === flip ? l.label === 0 : l.label === 1;
      return { body: [gammaItem(slug, up ? 'UP' : 'DOWN')] };
    });
    const r = await verifyLabels('5m', [b], { fetch: f });
    expect(r).toMatchObject({ windows: 6, compared: 4, agree: 3, voids: 1, missing: 1 });
    expect(r.pct).toBeCloseTo(75);
    expect(r.mismatches).toEqual([{ slug: flip, ours: ours[1]!.label ? 'UP' : 'DOWN', polymarket: ours[1]!.label ? 'DOWN' : 'UP' }]);
    expect(formatVerify(r)).toContain('75.0%');
  });

  it('limits the check to windows starting inside [fromSec, toSec)', async () => {
    const f = stubFetch((u) => ({ body: [gammaItem(u.searchParams.get('slug')!, 'UP')] }));
    const r = await verifyLabels('5m', [b], { fetch: f, fromSec: ours[4]!.start, toSec: ours[5]!.start + 1 });
    expect(r.windows).toBe(2);
    expect(f.calls).toHaveLength(2);
  });
});
