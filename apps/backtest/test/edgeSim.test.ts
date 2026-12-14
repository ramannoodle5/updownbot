import { FEATURE_NAMES, type ModelSpec, V0_MODEL, takerFee, windowFor } from '@dexup/core';
import { describe, expect, it } from 'vitest';
import type { Dataset } from '../src/dataset';
import { edgeSim, formatEdgeSim } from '../src/edgeSim';
import { gammaItem, stubFetch } from './stubFetch';

const S0 = 1797112800;
const starts = [0, 1, 2, 3, 4].map((k) => S0 + k * 300);
const slugs = starts.map((s) => windowFor('5m', s).slug);

/** Every vote +1 and bias 2 → pUp = sigmoid(2) ≈ 0.88 with full agreement: grade A+, direction UP. */
const spec: ModelSpec = { ...V0_MODEL('5m'), version: 't', weights: FEATURE_NAMES.map(() => 0), bias: 2 };

function dataset(): Dataset {
  const ds: Dataset = { X: [], y: new Uint8Array(0), meta: [] };
  for (const s of starts) {
    for (let t = s + 5; t <= s + 240; t += 5) {
      const x = new Float64Array(FEATURE_NAMES.length);
      for (let j = 0; j < 31; j++) x[j] = 1;
      ds.X.push(x);
      ds.meta.push({ slug: windowFor('5m', s).slug, tSec: t });
    }
  }
  ds.y = new Uint8Array(ds.X.length).fill(1);
  return ds;
}

// Window 0: resolves UP, Up trades at 0.50 → call UP, win.
// Window 1: resolves DOWN, same prices → call UP, loss.
// Window 2: not listed on Gamma → skipped.
// Window 3: listed, but no price history → skipped.
// Window 4: Up already at 0.95 → no edge, no call.
const fetchStub = () =>
  stubFetch((u) => {
    if (u.hostname === 'gamma-api.polymarket.com') {
      const slug = u.searchParams.get('slug')!;
      const k = slugs.indexOf(slug);
      if (k === 2) return { body: [] };
      return { body: [gammaItem(slug, k === 1 ? 'DOWN' : 'UP', `${k}1`, `${k}2`)] };
    }
    if (u.hostname === 'data-api.polymarket.com') {
      const token = u.searchParams.get('tokenId')!;
      const k = Number(token[0]);
      const start = Number(u.searchParams.get('start'));
      if (k === 3) return { body: { data: [] } };
      const up = token.endsWith('1');
      const p = k === 4 ? (up ? 0.95 : 0.05) : 0.5;
      const data = [];
      for (let t = start; t < starts[k]! + 300; t += 60) data.push({ timestamp: t, price: p, resolution_seconds: 60 });
      return { body: { data } };
    }
    return undefined;
  });

describe('edgeSim', () => {
  it('replays the state machine with history asks (+0.01) and reports calls, win rate and ROI per grade', async () => {
    const f = fetchStub();
    const r = await edgeSim('5m', dataset(), spec, { fetch: f, concurrency: 2 });
    expect(r.windows).toBe(5);
    expect(r.skippedNoMarket).toBe(1);
    expect(r.skippedNoHistory).toBe(1);
    expect(r.simulated).toBe(3);
    expect(r.noCall).toBe(1);
    const cost = 0.51 + takerFee(0.51);
    const ap = r.byGrade['A+'];
    expect(ap).toMatchObject({ calls: 2, wins: 1, losses: 1, voids: 0 });
    expect(ap.pnl).toBeCloseTo(1 / cost - 1 - 1, 10);
    expect(r.byGrade.A.calls).toBe(0);
    expect(r.calls).toEqual([
      expect.objectContaining({ slug: slugs[0], direction: 'UP', grade: 'A+', publishedSec: starts[0]! + 5, entry: 0.51, outcome: 'UP' }),
      expect.objectContaining({ slug: slugs[1], direction: 'UP', outcome: 'DOWN' }),
    ]);
    const md = formatEdgeSim(r);
    expect(md).toContain('| A+ | 2 | 50.0% |');
    expect(md).toMatch(/skipped.*1 not listed.*1 without price history/i);
  });

  it('counts VOID outcomes separately (50/50 payout) and leaves them out of the win rate', async () => {
    const f = stubFetch((u) =>
      u.hostname === 'gamma-api.polymarket.com'
        ? { body: [gammaItem(u.searchParams.get('slug')!, 'VOID', '01', '02')] }
        : { body: { data: [{ timestamp: S0 - 120, price: 0.5, resolution_seconds: 60 }] } },
    );
    const one: Dataset = dataset();
    const n = one.meta.filter((m) => m.slug === slugs[0]).length;
    const r = await edgeSim('5m', { X: one.X.slice(0, n), y: one.y.slice(0, n), meta: one.meta.slice(0, n) }, spec, { fetch: f });
    expect(r.byGrade['A+']).toMatchObject({ calls: 1, wins: 0, losses: 0, voids: 1 });
    expect(r.byGrade['A+'].pnl).toBeCloseTo(0.5 / (0.51 + takerFee(0.51)) - 1, 10);
    expect(formatEdgeSim(r)).toContain('| A+ | 1 | – |');
  });
});
