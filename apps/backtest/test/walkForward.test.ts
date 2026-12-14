import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FEATURE_NAMES, parseModelSpec, predictUp } from '@dexup/core';
import { afterEach, describe, expect, it } from 'vitest';
import type { Dataset } from '../src/dataset';
import { fitModel, makeFolds, periodsOf, walkForward } from '../src/walkForward';

describe('makeFolds', () => {
  const dates = ['2026-01-30', '2026-01-31', '2026-02-01', '2026-02-15', '2026-03-02', '2026-04-10', '2026-04-11'];

  it('groups dates into months and walks forward: train on all prior, calibrate on the month before, test the month', () => {
    expect(periodsOf(dates, 'month').map((p) => p.key)).toEqual(['2026-01', '2026-02', '2026-03', '2026-04']);
    expect(makeFolds(dates, 'month')).toEqual([
      { test: '2026-03', train: ['2026-01-30', '2026-01-31'], calib: ['2026-02-01', '2026-02-15'], testDates: ['2026-03-02'] },
      {
        test: '2026-04',
        train: ['2026-01-30', '2026-01-31', '2026-02-01', '2026-02-15'],
        calib: ['2026-03-02'],
        testDates: ['2026-04-10', '2026-04-11'],
      },
    ]);
  });

  it('supports daily folds and keeping only the last N (7 days → train 1–5, calibrate 6, test 7)', () => {
    const week = ['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12'];
    expect(makeFolds(week, 'day')).toHaveLength(5);
    expect(makeFolds(week, 'day', 1)).toEqual([
      { test: '2026-12-12', train: week.slice(0, 5), calib: ['2026-12-11'], testDates: ['2026-12-12'] },
    ]);
  });

  it('needs at least three periods', () => {
    expect(makeFolds(['2026-01-01', '2026-02-01'], 'month')).toEqual([]);
  });
});

/** Three days of synthetic rows where g_flow (feature 31) drives P(up) = sigmoid(3·x). */
function synth(): Dataset {
  let s = 11;
  const r = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const day = (d: string) => Date.parse(`${d}T00:00:00Z`) / 1000;
  const ds: Dataset = { X: [], y: new Uint8Array(0), meta: [] };
  const y: number[] = [];
  for (const d of ['2026-12-01', '2026-12-02', '2026-12-03']) {
    for (let i = 0; i < 1500; i++) {
      const x = new Float64Array(FEATURE_NAMES.length);
      x[31] = r() * 2 - 1;
      for (let j = 0; j < 31; j++) x[j] = x[31]!; // votes agree with the signal
      ds.X.push(x);
      y.push(r() < 1 / (1 + Math.exp(-3 * x[31]!)) ? 1 : 0);
      const start = day(d) + Math.floor(i / 48) * 300;
      ds.meta.push({ slug: `btc-updown-5m-${start}`, tSec: start + 5 + (i % 48) * 5 });
    }
  }
  ds.y = Uint8Array.from(y);
  return ds;
}

describe('walkForward', () => {
  let dir = '';
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

  it('writes the report (folds, grades, calibration deciles, reliability plot) and a loadable model', async () => {
    dir = mkdtempSync(join(tmpdir(), 'dexup-wf-'));
    const { report, model, result } = await walkForward('5m', {
      ds: synth(),
      unit: 'day',
      sampleEverySec: 5,
      train: { l2: 1e-3, epochs: 200, lr: 0.5 },
      edge: null,
      reportsDir: join(dir, 'reports'),
      modelsDir: join(dir, 'models'),
      runDate: '2026-12-13',
      log: () => {},
    });
    expect(report).toBe(join(dir, 'reports', '5m-2026-12-13.md'));
    expect(result.folds).toHaveLength(1);
    const md = readFileSync(report, 'utf8');
    for (const s of ['## Folds', '| 2026-12-03 | 1500 | 1500 | 1500 |', '### Every sample', '| A+ |', '## Calibration', '| 10 |', 'predicted p', '## Edge simulation', 'Not run.', '`5m-20261213`']) {
      expect(md).toContain(s);
    }
    const spec = parseModelSpec(JSON.parse(readFileSync(model, 'utf8')));
    expect(spec).toMatchObject({ version: '5m-20261213', kind: '5m' });
  });
});

describe('fitModel', () => {
  it('writes a valid ModelSpec whose calibrated p tracks the hit rate', () => {
    const ds = synth();
    const spec = fitModel(ds, '5m', 'day', { l2: 1e-3, epochs: 300, lr: 0.5 }, '5m-20261213');
    expect(() => parseModelSpec(JSON.parse(JSON.stringify(spec)))).not.toThrow();
    expect(spec).toMatchObject({ version: '5m-20261213', kind: '5m' });
    // the signal is copied into the 31 vote columns too, so the weight is spread over them
    expect(spec.weights.slice(0, 32).reduce((a, b) => a + b, 0)).toBeGreaterThan(2);
    expect(spec.calib!.x.length).toBeGreaterThan(2);
    const hi = new Float64Array(FEATURE_NAMES.length);
    hi.fill(0.9, 0, 32);
    const pHi = predictUp(spec, Array.from(hi));
    expect(pHi).toBeGreaterThan(0.8);
    expect(pHi).toBeLessThan(0.99);
  });
});
