import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { calibration, engineStatus, holdVsScalp, parseHeartbeat } from '../src/lib/admin';
import { config } from '@dexup/core';
import { gateAllPass, gateByMarket, gateMissingFill, gateStatus, gradeBands, wilson, type GateRow } from '../src/lib/gate';
import { engineState, hiddenSignals, scalpResults } from '../src/lib/db/schema';
import { callRow, insertCalls } from './helpers/calls';

function rows(n: number, wins: number, over: Partial<GateRow> = {}): GateRow[] {
  return Array.from({ length: n }, (_, i) => ({
    grade: 'A', outcome: i < wins ? 'WIN' : 'LOSS', pnlUsd: i < wins ? 60 : -100, ...over,
  }));
}

describe('wilson', () => {
  it('wilson 90% for 70/100 ≈ [0.62, 0.77]', () => {
    const [lo, hi] = wilson(70, 100);
    expect(lo).toBeCloseTo(0.62, 2);
    expect(hi).toBeCloseTo(0.77, 2);
  });

  it('n = 0 gives the widest interval', () => {
    expect(wilson(0, 0)).toEqual([0, 1]);
  });
});

describe('gateStatus', () => {
  it('gate fails under 100 calls', () => {
    const g = gateStatus(rows(99, 66));
    expect(g.A.n).toBe(99);
    expect(g.A.pass).toBe(false);
  });

  it('gate passes for A with 110 calls at 0.66 and positive roi', () => {
    const g = gateStatus(rows(110, 73)); // 73/110 = 0.664; ROI = (73·60 − 37·100)/11000 > 0
    expect(g.A).toMatchObject({ n: 110, bandLow: 0.64, bandHigh: 0.7, pass: true });
    expect(g.A.winRate).toBeCloseTo(0.6636, 3);
    expect(g.A.roiPct).toBeGreaterThan(0);
    expect(g.A.wilsonLow).toBeLessThan(0.66);
    expect(g.A.wilsonHigh).toBeGreaterThan(0.66);
  });

  it('fails when ROI is not positive even if the win rate fits', () => {
    const g = gateStatus(rows(110, 73, { pnlUsd: -1 }));
    expect(g.A.pass).toBe(false);
  });

  it('fails when the interval misses the band', () => {
    const g = gateStatus(rows(400, 360)); // 0.90 → interval far above A's [0.64, 0.70]
    expect(g.A.wilsonLow).toBeGreaterThan(0.7);
    expect(g.A.pass).toBe(false);
  });

  it('counts paper (non-public) calls; skips VOID and pending; bands per grade', () => {
    const g = gateStatus([
      ...rows(3, 2, { grade: 'B' }),
      { grade: 'B', outcome: 'VOID', pnlUsd: 0 },
      { grade: 'B', outcome: null, pnlUsd: null },
    ]);
    expect(g.B).toMatchObject({ n: 3, bandLow: 0.58, bandHigh: 0.64 });
    expect(g['A+']).toMatchObject({ n: 0, bandLow: 0.7, bandHigh: 1, pass: false });
  });
});

describe('gate per market (5m and 15m have their own cutoffs)', () => {
  const saved = config.gradesByKind;
  afterEach(() => {
    config.gradesByKind = saved;
  });

  it('gradeBands are the fixed spec bands whatever the market cutoffs; gateStatus(rows, kind) only counts that market', () => {
    config.gradesByKind = { '15m': { 'A+': { minP: 0.75, minAgree: 0.75 }, A: { minP: 0.68, minAgree: 0.66 }, B: { minP: 0.6, minAgree: 0.6 } } };
    const spec = { 'A+': [0.7, 1], A: [0.64, 0.7], B: [0.58, 0.64] };
    expect(gradeBands('15m')).toEqual(spec);
    expect(gradeBands('5m')).toEqual(spec);
    expect(gradeBands()).toEqual(spec);
    const all = [...rows(110, 73, { kind: '5m' }), ...rows(20, 10, { kind: '15m' })];
    expect(gateStatus(all, '5m').A).toMatchObject({ n: 110, bandLow: 0.64, pass: true });
    expect(gateStatus(all, '15m').A).toMatchObject({ n: 20, bandLow: 0.64, bandHigh: 0.7, pass: false });
  });

  it('gateByMarket: each market on its own; all pass only when every grade of both passes', () => {
    const pass = (kind: string) => (['A+', 'A', 'B'] as const).flatMap((grade) => {
      const [lo, hi] = gradeBands()[grade];
      const wins = Math.round(110 * Math.min(0.95, (lo + hi) / 2));
      return rows(110, wins, { kind, grade, pnlUsd: 0 }).map((r) => ({ ...r, pnlUsd: r.outcome === 'WIN' ? 80 : -100 }));
    });
    const g5 = gateByMarket(pass('5m'));
    expect(g5['5m'].A.pass).toBe(true);
    expect(g5['15m'].A.n).toBe(0);
    expect(gateAllPass(g5)).toBe(false);
    expect(gateAllPass(gateByMarket([...pass('5m'), ...pass('15m')]))).toBe(true);
    expect(gateMissingFill(gateByMarket([{ kind: '15m', grade: 'B', outcome: 'WIN', pnlUsd: null }]))).toBe(1);
  });
});

describe('gateStatus and missing fills', () => {
  it('ROI only over calls with pnl; win rate over all WIN/LOSS; counts the missing fills', () => {
    const g = gateStatus([
      { grade: 'B', outcome: 'WIN', pnlUsd: 50 },
      { grade: 'B', outcome: 'WIN', pnlUsd: null },
      { grade: 'B', outcome: 'LOSS', pnlUsd: -100 },
      { grade: 'B', outcome: 'LOSS', pnlUsd: null },
    ]);
    expect(g.B).toMatchObject({ n: 4, winRate: 0.5, missingFill: 2 });
    expect(g.B.roiPct).toBeCloseTo(-25, 6); // (50 − 100) / 200
    expect(g.A.missingFill).toBe(0);
  });
});

describe('engine status (feed_health + engine_heartbeat)', () => {
  const NOW = 1_800_000_000_000;
  it('parseHeartbeat accepts only the engine contract', () => {
    expect(parseHeartbeat({ at: NOW, healthy: true, publicMode: false, clockOffsetMs: -1250, lateRatio: 0.031 })).toEqual({
      at: NOW, healthy: true, publicMode: false, clockOffsetMs: -1250, lateRatio: 0.031,
    });
    expect(parseHeartbeat({ at: NOW, healthy: true })).toEqual({ at: NOW, healthy: true, publicMode: null, clockOffsetMs: null, lateRatio: null });
    expect(parseHeartbeat({ at: NOW, healthy: true, clockOffsetMs: 'x', lateRatio: Number.NaN })).toMatchObject({ clockOffsetMs: null, lateRatio: null });
    expect(parseHeartbeat({ at: 'x', healthy: true })).toBeNull();
    expect(parseHeartbeat(null)).toBeNull();
  });

  it('a venue is stale after staleFeedMs + 5 s; offline after 15 s without a heartbeat', () => {
    const st = engineStatus(
      { a: NOW - 7_999, b: NOW - 8_001, c: null },
      { at: NOW - 14_000, healthy: false, publicMode: true },
      NOW,
      false,
    );
    expect(st.venues).toEqual([
      { venue: 'a', lastMs: NOW - 7_999, ageMs: 7_999, stale: false },
      { venue: 'b', lastMs: NOW - 8_001, ageMs: 8_001, stale: true },
      { venue: 'c', lastMs: null, ageMs: null, stale: true },
    ]);
    expect(st).toMatchObject({ online: true, healthy: false, publicMode: true, publicModeSource: 'engine' });
    const off = engineStatus({}, { at: NOW - 15_001, healthy: true, publicMode: false }, NOW, true);
    expect(off.online).toBe(false);
  });

  it('carries the clock offset and late-trade ratio; flags late trouble above 20%', () => {
    const hb = (lateRatio: number | null) => ({ at: NOW, healthy: true, publicMode: true, clockOffsetMs: 2400, lateRatio });
    expect(engineStatus({}, hb(0.05), NOW, false)).toMatchObject({ clockOffsetMs: 2400, lateRatio: 0.05, lateTrouble: false });
    expect(engineStatus({}, hb(0.25), NOW, false).lateTrouble).toBe(true);
    expect(engineStatus({}, null, NOW, false)).toMatchObject({ clockOffsetMs: null, lateRatio: null, lateTrouble: false });
  });

  it('without a heartbeat: offline, health unknown, PUBLIC_MODE from the web env (labelled)', () => {
    expect(engineStatus({}, null, NOW, true)).toMatchObject({
      online: false, healthy: null, heartbeatAt: null, publicMode: true, publicModeSource: 'web env',
    });
    expect(engineStatus({}, { at: NOW, healthy: true, publicMode: null }, NOW, false)).toMatchObject({
      publicMode: false, publicModeSource: 'web env',
    });
  });
});

describe('calibration', () => {
  it('buckets p by decile and compares with what happened', () => {
    const t = calibration([
      { p: 0.61, outcome: 'WIN' }, { p: 0.65, outcome: 'LOSS' }, { p: 0.72, outcome: 'WIN' }, { p: 0.75, outcome: 'VOID' },
      { p: 0.7, outcome: null },
    ]);
    expect(t).toEqual([
      { from: 0.6, to: 0.7, n: 2, avgP: 0.63, actual: 0.5 },
      { from: 0.7, to: 0.8, n: 1, avgP: 0.72, actual: 1 },
    ]);
  });
});

describe('holdVsScalp', () => {
  it('compares hold P&L with each scalp rule per grade × market', () => {
    const t = holdVsScalp(
      [
        { id: 'a', grade: 'A', kind: '5m', outcome: 'WIN', pnlUsd: 80 },
        { id: 'b', grade: 'A', kind: '5m', outcome: 'LOSS', pnlUsd: -100 },
        { id: 'c', grade: 'B', kind: '15m', outcome: null, pnlUsd: null },
        { id: 'd', grade: 'A', kind: '5m', outcome: 'WIN', pnlUsd: null },
      ],
      [
        { calloutId: 'a', ruleId: '5m-a', pnlUsd: 20 },
        { calloutId: 'b', ruleId: '5m-a', pnlUsd: -15 },
        { calloutId: 'b', ruleId: '5m-b', pnlUsd: -20 },
      ],
    );
    expect(t).toEqual([
      { grade: 'A', kind: '5m', n: 2, holdPnl: -20, missingFill: 1, rules: { '5m-a': { n: 2, pnl: 5 }, '5m-b': { n: 1, pnl: -20 } } },
    ]);
  });
});

describe('admin API auth', () => {
  const routes = ['killswitch', 'gate', 'scalps', 'hidden'] as const;
  beforeEach(() => vi.resetModules());
  afterEach(() => {
    vi.doUnmock('../src/lib/auth');
    vi.doUnmock('../src/lib/db/client');
  });

  it('admin API returns 403 for non-admin', async () => {
    vi.doMock('../src/lib/auth', () => ({ getSessionPlan: async () => ({ userId: 'u-1', plan: 'pro', isAdmin: false }) }));
    vi.doMock('../src/lib/db/client', () => ({ getDb: () => { throw new Error('must not touch the db'); } }));
    for (const r of routes) {
      const mod = await import(`../src/app/api/admin/${r}/route.ts`);
      expect((await mod.GET()).status).toBe(403);
    }
    const { POST } = await import('../src/app/api/admin/killswitch/route');
    const res = await POST(new Request('http://x/api/admin/killswitch', { method: 'POST', body: JSON.stringify({ on: true }) }));
    expect(res.status).toBe(403);
  });

  it('killswitch POST refuses cross-site requests and non-JSON bodies', async () => {
    vi.doMock('../src/lib/auth', () => ({ getSessionPlan: async () => ({ userId: 'admin', plan: 'pro', isAdmin: true }) }));
    vi.doMock('../src/lib/db/client', () => ({ getDb: () => { throw new Error('must not touch the db'); } }));
    const { POST } = await import('../src/app/api/admin/killswitch/route');
    const req = (headers: Record<string, string>) =>
      new Request('http://x/api/admin/killswitch', { method: 'POST', body: JSON.stringify({ on: true }), headers });
    expect((await POST(req({ origin: 'https://evil.test', 'content-type': 'application/json' }))).status).toBe(403);
    expect((await POST(req({ 'content-type': 'application/json' }))).status).toBe(403);
    expect((await POST(req({ origin: 'http://x', 'content-type': 'text/plain' }))).status).toBe(415);
  });

  it('signed-out visitors get 403 too', async () => {
    vi.doMock('../src/lib/auth', () => ({ getSessionPlan: async () => ({ userId: null, plan: 'free', isAdmin: false }) }));
    const { GET } = await import('../src/app/api/admin/gate/route');
    expect((await GET()).status).toBe(403);
  });
});

describe.skipIf(!process.env.DATABASE_URL)('admin API (db)', () => {
  let ctx: Awaited<ReturnType<typeof import('./helpers/tempDb').createTempDb>>;
  beforeAll(async () => {
    ctx = await (await import('./helpers/tempDb')).createTempDb(process.env.DATABASE_URL!);
    await insertCalls(ctx.db, [callRow({ id: 'pub', grade: 'A' }), callRow({ id: 'paper', grade: 'A', public: false, outcome: 'LOSS', pnlUsd: -100 })]);
    await ctx.db.insert(scalpResults).values({ calloutId: 'paper', ruleId: '5m-a', entry: 0.55, exit: 0.4, reason: 'SL', pnlUsd: -30 });
    await ctx.db.insert(hiddenSignals).values({ kind: '5m', slug: 's', at: new Date(), direction: 'UP', grade: 'C', p: 0.55, agree: 0.5, edge: 0.01, reason: 'grade below B' });
  });
  afterAll(() => ctx?.close());
  beforeEach(() => {
    vi.resetModules();
    vi.doMock('../src/lib/auth', () => ({ getSessionPlan: async () => ({ userId: 'admin', plan: 'pro', isAdmin: true }) }));
    vi.doMock('../src/lib/db/client', () => ({ getDb: () => ctx.db }));
  });
  afterEach(() => {
    vi.doUnmock('../src/lib/auth');
    vi.doUnmock('../src/lib/db/client');
  });

  it('kill switch toggles engine_state.kill_switch', async () => {
    const { GET, POST } = await import('../src/app/api/admin/killswitch/route');
    expect(await (await GET()).json()).toEqual({ on: false });
    const post = (body: unknown) => POST(new Request('http://x', {
      method: 'POST', body: JSON.stringify(body), headers: { origin: 'http://x', 'content-type': 'application/json' },
    }));
    expect((await post({ on: 'yes' })).status).toBe(400);
    expect(await (await post({ on: true })).json()).toEqual({ on: true });
    const row = await ctx.db.select().from(engineState);
    expect(row).toEqual([{ key: 'kill_switch', value: true }]);
    expect(await (await post({ on: false })).json()).toEqual({ on: false });
  });

  it('gate counts paper calls; scalps and hidden are admin-only data', async () => {
    const gate = await (await (await import('../src/app/api/admin/gate/route')).GET()).json();
    expect(gate.markets['5m'].A.n).toBe(2);
    expect(gate.markets['15m'].A.n).toBe(0);
    expect(gate.engine).toMatchObject({ online: false, publicMode: false, publicModeSource: 'web env' });
    expect(gate.missingFill).toBe(0);
    const scalps = await (await (await import('../src/app/api/admin/scalps/route')).GET()).json();
    expect(scalps.rows).toEqual([{ grade: 'A', kind: '5m', n: 2, holdPnl: -18.18, missingFill: 0, rules: { '5m-a': { n: 1, pnl: -30 } } }]);
    const hidden = await (await (await import('../src/app/api/admin/hidden/route')).GET()).json();
    expect(hidden.rows).toHaveLength(1);
    expect(hidden.rows[0]).toMatchObject({ grade: 'C', reason: 'grade below B' });
  });
});
