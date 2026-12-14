import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  getPublicCall, listDailyHashes, listPublicCalls, publicStatRows, recentPublicCalls, toPublicCall,
} from '../src/lib/queries/public';
import { dailyHashes, scalpResults } from '../src/lib/db/schema';
import { callRow, insertCalls } from './helpers/calls';

describe('toPublicCall', () => {
  it('never carries votes or anything scalp-related', () => {
    const keys = Object.keys(toPublicCall(callRow()));
    expect(keys).not.toContain('votes');
    expect(keys.some((k) => /scalp/i.test(k))).toBe(false);
    expect(keys).not.toContain('public');
  });
});

describe.skipIf(!process.env.DATABASE_URL)('public data module (db)', () => {
  let ctx: Awaited<ReturnType<typeof import('./helpers/tempDb').createTempDb>>;
  const now = new Date();
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600_000);

  beforeAll(async () => {
    ctx = await (await import('./helpers/tempDb')).createTempDb(process.env.DATABASE_URL!);
    await insertCalls(ctx.db, [
      callRow({ id: 'p1', publishedAt: hoursAgo(5), grade: 'A+', kind: '5m', modelVersion: 'v1' }),
      callRow({ id: 'p2', publishedAt: hoursAgo(4), grade: 'A', kind: '15m', modelVersion: 'v2', outcome: 'LOSS', pnlUsd: -100 }),
      callRow({ id: 'p3', publishedAt: hoursAgo(3), grade: 'B', kind: '5m', modelVersion: 'v2', outcome: null, pnlUsd: null }),
      callRow({ id: 'void', publishedAt: hoursAgo(2), outcome: 'VOID', pnlUsd: 0 }),
      callRow({ id: 'paper', publishedAt: hoursAgo(1), public: false }),
      callRow({ id: 'fresh', publishedAt: new Date(now.getTime() - 60_000) }), // window still open
      // Window closed 1 min ago and already settled: public right away (no 15-minute delay any more).
      callRow({ id: 'just-settled', publishedAt: new Date(now.getTime() - 5 * 60_000), windowStart: Math.floor(now.getTime() / 1000) - 360, windowEnd: Math.floor(now.getTime() / 1000) - 60 }),
      // Window closed, not settled yet: hidden until Polymarket resolves it.
      callRow({ id: 'unsettled', publishedAt: new Date(now.getTime() - 10 * 60_000), windowStart: Math.floor(now.getTime() / 1000) - 700, windowEnd: Math.floor(now.getTime() / 1000) - 400, outcome: null, pnlUsd: null, resolvedAt: null }),
    ]);
    await ctx.db.insert(scalpResults).values({ calloutId: 'p1', ruleId: '5m-a', entry: 0.55, exit: 0.7, reason: 'TP', pnlUsd: 20 });
    await ctx.db.insert(dailyHashes).values([
      { day: '2027-01-14', prevHash: '0', hash: 'aaa', count: 3, githubUrl: 'https://github.com/x/1' },
      { day: '2027-01-15', prevHash: 'aaa', hash: 'bbb', count: 2, githubUrl: null },
    ]);
  });
  afterAll(() => ctx?.close());

  it('getPublicCall: only settled public calls whose window has ended', async () => {
    expect((await getPublicCall(ctx.db, 'p1', now))?.id).toBe('p1');
    expect(await getPublicCall(ctx.db, 'paper', now)).toBeNull();
    expect(await getPublicCall(ctx.db, 'fresh', now)).toBeNull(); // window still open
    expect(await getPublicCall(ctx.db, 'missing', now)).toBeNull();
    expect(await getPublicCall(ctx.db, 'p3', now)).toBeNull(); // pending: never on the public record
    expect(await getPublicCall(ctx.db, 'unsettled', now)).toBeNull();
    expect((await getPublicCall(ctx.db, 'just-settled', now))?.id).toBe('just-settled'); // no 15-minute delay
  });

  it('listPublicCalls: newest first, settled public calls only, with filters and paging', async () => {
    const all = await listPublicCalls(ctx.db, {}, { page: 1, pageSize: 50 }, now);
    expect(all.rows.map((r) => r.id)).toEqual(['just-settled', 'void', 'p2', 'p1']);
    expect(all.total).toBe(4);
    expect((await listPublicCalls(ctx.db, { kind: '15m' }, { page: 1, pageSize: 50 }, now)).rows.map((r) => r.id)).toEqual(['p2']);
    expect((await listPublicCalls(ctx.db, { grade: 'B' }, { page: 1, pageSize: 50 }, now)).rows).toEqual([]);
    expect((await listPublicCalls(ctx.db, { model: 'v2' }, { page: 1, pageSize: 50 }, now)).total).toBe(1);
    expect((await listPublicCalls(ctx.db, { from: hoursAgo(4.5), to: hoursAgo(1.5) }, { page: 1, pageSize: 50 }, now))
      .rows.map((r) => r.id)).toEqual(['void', 'p2']);
    const page2 = await listPublicCalls(ctx.db, {}, { page: 2, pageSize: 3 }, now);
    expect(page2.rows.map((r) => r.id)).toEqual(['p1']);
    expect(page2.total).toBe(4);
  });

  it('publicStatRows feed summarize only settled public rows', async () => {
    const rows = await publicStatRows(ctx.db, now);
    expect(rows.every((r) => r.public && r.outcome !== null)).toBe(true);
    expect(rows).toHaveLength(4);
  });

  it('recentPublicCalls returns settled public calls only', async () => {
    expect((await recentPublicCalls(ctx.db, 10, now)).map((r) => r.id)).toEqual(['just-settled', 'void', 'p2', 'p1']);
  });

  it('listDailyHashes newest first', async () => {
    expect((await listDailyHashes(ctx.db, 10)).map((h) => h.day)).toEqual(['2027-01-15', '2027-01-14']);
  });
});
