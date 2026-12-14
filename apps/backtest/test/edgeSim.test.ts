import { FEATURE_NAMES, type ModelSpec, V0_MODEL, takerFee, windowFor } from '@dexup/core';
import { describe, expect, it } from 'vitest';
import type { Dataset } from '../src/dataset';
import { CAVEAT, edgeSim, formatEdgeSim, labelInSample, summarize } from '../src/edgeSim';
import { gammaItem, stubFetch } from './stubFetch';

const S0 = 1797112800;
const starts = [0, 1, 2, 3, 4, 5].map((k) => S0 + k * 300);
const slugs = starts.map((s) => windowFor('5m', s).slug);

/** Every vote +1 and bias 2 → pUp = sigmoid(2) ≈ 0.88 with full agreement: grade A+, direction UP. */
const spec: ModelSpec = { ...V0_MODEL('5m'), version: 't', weights: FEATURE_NAMES.map(() => 0), bias: 2 };

function dataset(only?: number): Dataset {
  const ds: Dataset = { X: [], y: new Uint8Array(0), meta: [] };
  for (const [k, s] of starts.entries()) {
    if (only !== undefined && k !== only) continue;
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

const cost = (a: number) => a + takerFee(a);

// Window 0: resolves UP; Up 0.50 before the open, 0.60 from the open → call UP at start+5, win.
//   optimistic entry = closed bucket at publish+10 (pre-open 0.50) + 0.01; pessimistic = bucket
//   containing publish+10 (0.60) + 0.01.
// Window 1: resolves DOWN, flat 0.50 → call UP, loss.
// Window 2: not listed on Gamma → skipped.
// Window 3: listed, no price history → skipped.
// Window 4: Up already at 0.95 → ask above maxAsk / no edge, no call.
// Window 5: the only price bucket closes 60 s before the open → > 60 s old at every sample → no ask → no call.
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
      const data = [];
      const stop = k === 5 ? starts[k]! - 60 : starts[k]! + 300; // k=5: one bucket, closing 65 s before start+5
      for (let t = start; t < stop; t += 60) {
        let p = 0.5;
        if (k === 4) p = up ? 0.95 : 0.05;
        if (k === 0 && t >= starts[0]!) p = up ? 0.6 : 0.4;
        data.push({ timestamp: t, price: p, resolution_seconds: 60 });
      }
      return { body: { data } };
    }
    return undefined;
  });

describe('edgeSim', () => {
  it('replays the state machine and reports optimistic and pessimistic entries per call', async () => {
    const r = await edgeSim('5m', dataset(), spec, { fetch: fetchStub(), concurrency: 2 });
    expect(r).toMatchObject({ windows: 6, simulated: 4, skippedNoMarket: 1, skippedNoHistory: 1, noCall: 2 });
    expect(r.calls).toHaveLength(2);
    const [win, loss] = r.calls;
    expect(win).toMatchObject({ slug: slugs[0], direction: 'UP', grade: 'A+', publishedSec: starts[0]! + 5, secToPublish: 5, outcome: 'UP' });
    expect(win!.askAtPublish).toBeCloseTo(0.51, 12);
    expect(win!.entryOpt).toBeCloseTo(0.51, 12);
    expect(win!.entryPess).toBeCloseTo(0.61, 12);
    expect(win!.pnlOpt).toBeCloseTo(1 / cost(0.51) - 1, 10);
    expect(win!.pnlPess).toBeCloseTo(1 / cost(0.61) - 1, 10);
    expect(loss).toMatchObject({ slug: slugs[1], outcome: 'DOWN', pnlOpt: -1, pnlPess: -1 });
  });

  it('summarizes per grade with Wilson intervals and bootstrap ROI intervals', async () => {
    const r = await edgeSim('5m', dataset(), spec, { fetch: fetchStub() });
    const s = summarize(r.calls);
    expect(s['A+']).toMatchObject({ calls: 2, wins: 1, losses: 1, voids: 0 });
    expect(s['A+'].roiOpt).toBeCloseTo((1 / cost(0.51) - 1 - 1) / 2, 10);
    expect(s['A+'].roiPess).toBeCloseTo((1 / cost(0.61) - 1 - 1) / 2, 10);
    expect(s['A+'].ciOpt[0]).toBeLessThanOrEqual(s['A+'].roiOpt);
    expect(s['A+'].ciOpt[1]).toBeGreaterThanOrEqual(s['A+'].roiOpt);
    expect(s.All.calls).toBe(2);
    expect(s.A.calls).toBe(0);
  });

  it('formats both ROIs, the time-to-publish distribution, n windows/days and the caveat', async () => {
    const r = await edgeSim('5m', dataset(), spec, { fetch: fetchStub() });
    const md = formatEdgeSim(r);
    expect(CAVEAT).toBe('Backtest ROI is an estimate, not a customer number. Real ROI comes from paper-mode fills.');
    expect(md).toContain(CAVEAT);
    expect(md).toMatch(/\| A\+ \| 2 \| 50\.0% \(\d+\.\d–\d+\.\d%\) \|/);
    expect(md).toMatch(/ROI optimistic/);
    expect(md).toMatch(/ROI pessimistic/);
    expect(md).toMatch(/Time to publish.*median 5 s/s);
    expect(md).toMatch(/6 windows: simulated 4 over 1 day/);
    expect(md).toMatch(/1 not listed or unresolved, 1 without price history/);
  });

  it('counts only the days of simulated windows (a skipped window on another day adds none)', async () => {
    const ds = dataset();
    const nextDay = S0 + 86_400;
    const lateSlug = windowFor('5m', nextDay).slug;
    for (let t = nextDay + 5; t <= nextDay + 240; t += 5) {
      ds.X.push(new Float64Array(FEATURE_NAMES.length).fill(1));
      ds.meta.push({ slug: lateSlug, tSec: t });
    }
    ds.y = new Uint8Array(ds.X.length).fill(1);
    const base = fetchStub();
    const f = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(url));
      if (u.hostname === 'gamma-api.polymarket.com' && u.searchParams.get('slug') === lateSlug) {
        return new Response('[]', { headers: { 'content-type': 'application/json' } });
      }
      return base(url, init);
    }) as typeof fetch;
    const r = await edgeSim('5m', ds, spec, { fetch: f });
    expect(r).toMatchObject({ windows: 7, simulated: 4, skippedNoMarket: 2 });
    expect(r.days).toHaveLength(1);
    expect(formatEdgeSim(r)).toMatch(/7 windows: simulated 4 over 1 day/);
  });

  it('keeps blockquotes (the caveat) intact when labelling IN-SAMPLE', () => {
    expect(labelInSample(`> **${CAVEAT}**\n\nplain\n| a | b |\n|---|---|\n| 1 | 2 |`)).toBe(
      `> IN-SAMPLE: **${CAVEAT}**\n\nIN-SAMPLE: plain\n| IN-SAMPLE a | b |\n|---|---|\n| IN-SAMPLE 1 | 2 |`,
    );
  });

  it('labels every output line IN-SAMPLE when asked (table separators excepted)', async () => {
    const r = await edgeSim('5m', dataset(), spec, { fetch: fetchStub() });
    const lines = formatEdgeSim(r, { inSample: true })
      .split('\n')
      .filter((l) => l.trim() && !/^\|[-| ]+\|$/.test(l));
    expect(lines.length).toBeGreaterThan(5);
    for (const l of lines) expect(l).toContain('IN-SAMPLE');
  });

  it('counts VOID outcomes separately (50/50 payout) and leaves them out of the win rate', async () => {
    const f = stubFetch((u) =>
      u.hostname === 'gamma-api.polymarket.com'
        ? { body: [gammaItem(u.searchParams.get('slug')!, 'VOID', '01', '02')] }
        : { body: { data: [{ timestamp: S0 - 60, price: 0.5, resolution_seconds: 60 }, { timestamp: S0, price: 0.5, resolution_seconds: 60 }] } },
    );
    const r = await edgeSim('5m', dataset(0), spec, { fetch: f });
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]!.pnlOpt).toBeCloseTo(0.5 / cost(0.51) - 1, 10);
    expect(summarize(r.calls)['A+']).toMatchObject({ calls: 1, wins: 0, losses: 0, voids: 1 });
    expect(formatEdgeSim(r)).toContain('| A+ | 1 | – |');
  });
});
