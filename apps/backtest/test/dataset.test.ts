import { type Bar, FEATURE_NAMES, twap60, windowFor } from '@dexup/core';
import { describe, expect, it } from 'vitest';
import { WARMUP_SEC, appendFilled, buildDataset, windowLabels } from '../src/dataset';

const B0 = 1797000000; // multiple of 300 and 900
const N = WARMUP_SEC + 600; // warm-up plus two 5m windows

function synthBars(n: number, seed = 5): Bar[] {
  let s = seed;
  const r = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  let p = 50000;
  const out: Bar[] = [];
  for (let i = 0; i < n; i++) {
    const o = p;
    p += (r() - 0.5) * 20;
    const buy = r() * 3;
    const sell = r() * 3;
    out.push({
      t: B0 + i, o, h: Math.max(o, p) + 1, l: Math.min(o, p) - 1, c: p,
      buyVol: buy, sellVol: sell, trades: 5, bigBuyVol: 0, bigSellVol: 0,
      venueDelta: { 'binance-fut': buy - sell, 'binance-spot': 0, coinbase: 0, bybit: 0 },
    });
  }
  return out;
}

const bars = synthBars(N);

describe('buildDataset', () => {
  const ds = buildDataset([bars], '5m', 60);

  it('samples every step inside [start+5, end-cutoff] once warm-up is available', () => {
    const w1 = windowFor('5m', B0 + WARMUP_SEC);
    const w2 = windowFor('5m', B0 + WARMUP_SEC + 300);
    expect(ds.meta).toEqual([
      ...[5, 65, 125, 185].map((d) => ({ slug: w1.slug, tSec: w1.start + d })),
      ...[5, 65, 125, 185].map((d) => ({ slug: w2.slug, tSec: w2.start + d })),
    ]);
    expect(ds.X).toHaveLength(8);
    expect(ds.X[0]).toHaveLength(FEATURE_NAMES.length);
    expect(ds.y).toBeInstanceOf(Uint8Array);
  });

  it('labels each row twap60(end) >= twap60(start)', () => {
    for (let i = 0; i < ds.meta.length; i++) {
      const w = windowFor('5m', ds.meta[i]!.tSec);
      expect(ds.y[i]).toBe(twap60(bars, w.end)! >= twap60(bars, w.start)! ? 1 : 0);
    }
  });

  it('dataset has no lookahead: mutating bars at t >= tSec does not change that row', () => {
    const k = 6; // second window, start+125
    const tSec = ds.meta[k]!.tSec;
    const mutated = bars.map((b) =>
      b.t < tSec ? b : { ...b, o: b.o * 1.02, h: b.h * 1.03, l: b.l * 1.01, c: b.c * 1.02, buyVol: b.buyVol * 4, sellVol: 0, venueDelta: { ...b.venueDelta, 'binance-fut': 9 } },
    );
    const ds2 = buildDataset([mutated], '5m', 60);
    const k2 = ds2.meta.findIndex((m) => m.tSec === tSec);
    expect(k2).toBe(k);
    expect(Array.from(ds2.X[k2]!)).toEqual(Array.from(ds.X[k]!));
    // and the mutation is visible to later rows (the test would be vacuous otherwise)
    expect(Array.from(ds2.X[k + 1]!)).not.toEqual(Array.from(ds.X[k + 1]!));
  });

  it('gives the same rows when the bars arrive split across days (rolling buffer)', () => {
    const cut = WARMUP_SEC + 137;
    const split = buildDataset([bars.slice(0, cut), bars.slice(cut)], '5m', 60);
    expect(split.meta).toEqual(ds.meta);
    expect(Array.from(split.y)).toEqual(Array.from(ds.y));
    expect(split.X.map((x) => Array.from(x))).toEqual(ds.X.map((x) => Array.from(x)));
  });

  it('skips everything without enough warm-up', () => {
    expect(buildDataset([bars.slice(0, WARMUP_SEC)], '5m', 60).X).toHaveLength(0);
  });
});

describe('appendFilled', () => {
  it('fills missing seconds between days with flat bars at the last close', () => {
    const buf = bars.slice(0, 3);
    appendFilled(buf, bars.slice(6, 8));
    expect(buf.map((b) => b.t)).toEqual([B0, B0 + 1, B0 + 2, B0 + 3, B0 + 4, B0 + 5, B0 + 6, B0 + 7]);
    expect(buf[3]).toMatchObject({ o: bars[2]!.c, c: bars[2]!.c, buyVol: 0, trades: 0 });
  });

  it('drops bars that overlap what is already buffered', () => {
    const buf = bars.slice(0, 5);
    appendFilled(buf, bars.slice(3, 7));
    expect(buf.map((b) => b.t)).toEqual([0, 1, 2, 3, 4, 5, 6].map((i) => B0 + i));
  });
});

describe('windows over flat-filled gaps', () => {
  it('skips a window whose start or end TWAP span has fewer than 30 seconds with real trades', () => {
    const labels = windowLabels([bars], '5m');
    const a = labels[10]!; // gap over its start span
    const b = labels[20]!; // gap over its end span
    const gappy = bars.map((x) =>
      (x.t >= a.start - 60 && x.t < a.start - 25) || (x.t >= b.start + 240 && x.t < b.start + 300) ? { ...x, trades: 0 } : x,
    );
    const got = windowLabels([gappy], '5m').map((l) => l.slug);
    expect(got).not.toContain(a.slug);
    expect(got).not.toContain(b.slug);
    // each gap sits on a boundary shared by two windows (end TWAP of one = start TWAP of the next)
    expect(got).not.toContain(labels[9]!.slug);
    expect(got).not.toContain(labels[21]!.slug);
    expect(got).toHaveLength(labels.length - 4);
    // 25 traded seconds is < 30 → skipped; but a short 20 s gap (40 traded seconds) is kept
    const short = bars.map((x) => (x.t >= a.start - 60 && x.t < a.start - 40 ? { ...x, trades: 0 } : x));
    expect(windowLabels([short], '5m').map((l) => l.slug)).toContain(a.slug);
  });
});

describe('windowLabels', () => {
  it('labels every window whose start and end TWAPs exist, matching the dataset', () => {
    const labels = windowLabels([bars], '5m');
    expect(labels.length).toBe(Math.floor((N - 60) / 300)); // first window needs 60 s before its start
    const ds = buildDataset([bars], '5m', 60);
    for (let i = 0; i < ds.meta.length; i++) {
      const l = labels.find((x) => x.slug === ds.meta[i]!.slug)!;
      expect(l.label).toBe(ds.y[i]);
    }
  });
});
