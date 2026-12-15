import type { PublishedCall } from '@dexup/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { createDb, type Db } from '../src/db/client.ts';
import {
  calloutsForDay, getKillSwitch, insertBar1m, insertCallout, insertDailyHash, lastDailyHash, pendingCallouts, planFor,
  calloutById, calloutEventList, setEngineHeartbeat, setFeedHealth, dailyHashesWithoutUrl, deletePushSubscription, insertEvent, pushTargets, prune1m, prune1s, recentBars1s, setDailyHashUrl, recentResults, resolveCallout, setEntryFill, upsertBars1s, recordSettlement,
} from '../src/db/repo.ts';
import { engineState, marketSettlements, profiles, pushSubscriptions } from '../src/db/schema.ts';

async function expectAppendOnly(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: Error & { cause?: Error }) => e);
  expect(err).not.toBeNull();
  expect(err?.cause?.message ?? err?.message).toMatch(/append-only/);
}

const call = (id: string, publishedSec: number, end = publishedSec + 200): PublishedCall => ({
  id,
  window: { kind: '5m', start: end - 300, end, slug: `btc-updown-5m-${end - 300}` },
  publishedSec,
  direction: 'UP',
  grade: 'A',
  p: 0.66,
  agree: 0.7,
  reasons: ['rsi', 'macd'],
  askAtPublish: 0.5,
  maxPrice: 0.58,
  edge: 0.09,
  priceToBeat: 100000.5,
  modelVersion: 'v0',
  votes: { rsi: 1, macd: -1 },
});

/** Record tables this file empties between tests; they refuse TRUNCATE (migration 0003). */
const GUARDED = ['callouts', 'callout_events', 'daily_hashes'] as const;

/**
 * Empties the tables between tests. The record tables' TRUNCATE guards are disabled for this one
 * transaction only: ALTER TABLE is transactional, so they are back on at commit (or rollback).
 */
async function resetTables(db: Db): Promise<void> {
  await db.transaction(async (tx) => {
    for (const t of GUARDED) await tx.execute(sql.raw(`ALTER TABLE ${t} DISABLE TRIGGER ${t}_no_truncate`));
    await tx.execute(sql`TRUNCATE callouts, callout_events, bars_1s, daily_hashes, profiles, engine_state, push_subscriptions, market_settlements`);
    for (const t of GUARDED) await tx.execute(sql.raw(`ALTER TABLE ${t} ENABLE TRIGGER ${t}_no_truncate`));
  });
}

describe.skipIf(!process.env.DATABASE_URL)('repo', () => {
  let db: Db;
  let close: () => Promise<void>;
  beforeAll(() => ({ db, close } = createDb(process.env.DATABASE_URL!)));
  afterAll(() => close());
  beforeEach(() => resetTables(db));

  it('insert then read callout', async () => {
    await insertCallout(db, call('c1', 1_800_000_000), true);
    const rows = await calloutsForDay(db, '2027-01-15', { publicOnly: false });
    expect(rows).toHaveLength(1);
    const r = rows[0]!;
    expect(r).toMatchObject({
      id: 'c1', kind: '5m', direction: 'UP', grade: 'A', p: 0.66, reasons: ['rsi', 'macd'],
      votes: { rsi: 1, macd: -1 }, public: true, outcome: null, entryFill: null, priceToBeat: 100000.5,
    });
    expect(r.publishedAt.getTime()).toBe(1_800_000_000_000);
    expect(r.windowEnd).toBe(1_800_000_200);
  });

  it('calloutsForDay filters by UTC day and publicOnly, ordered by id', async () => {
    await insertCallout(db, call('b', 1_800_000_000), false);
    await insertCallout(db, call('a', 1_800_000_100), true);
    await insertCallout(db, call('z', 1_800_000_000 + 86400), true);
    expect((await calloutsForDay(db, '2027-01-15', { publicOnly: false })).map((r) => r.id)).toEqual(['a', 'b']);
    expect((await calloutsForDay(db, '2027-01-15', { publicOnly: true })).map((r) => r.id)).toEqual(['a']);
  });

  it("recordSettlement stores Polymarket's prices once (first write wins)", async () => {
    await recordSettlement(db, 'btc-updown-5m-1', 45_440.5, 45_520.27);
    await recordSettlement(db, 'btc-updown-5m-1', 1, 2);
    expect(await db.select({ p: marketSettlements.priceToBeat, f: marketSettlements.finalPrice }).from(marketSettlements))
      .toEqual([{ p: 45_440.5, f: 45_520.27 }]);
  });

  it('resolveCallout twice keeps first outcome', async () => {
    await insertCallout(db, call('c1', 1_800_000_000), true);
    expect(await resolveCallout(db, 'c1', 'WIN', 12.5)).toBe(true);
    expect(await resolveCallout(db, 'c1', 'LOSS', -5)).toBe(false);
    const r = (await calloutsForDay(db, '2027-01-15', { publicOnly: false }))[0]!;
    expect(r.outcome).toBe('WIN');
    expect(r.pnlUsd).toBe(12.5);
    expect(r.resolvedAt).toBeInstanceOf(Date);
  });

  it('setEntryFill sets once', async () => {
    await insertCallout(db, call('c1', 1_800_000_000), true);
    expect(await setEntryFill(db, 'c1', 0.52, new Date(1_800_000_010_000))).toBe(true);
    expect(await setEntryFill(db, 'c1', 0.9, new Date())).toBe(false);
    const r = (await calloutsForDay(db, '2027-01-15', { publicOnly: false }))[0]!;
    expect(r.entryFill).toBe(0.52);
  });

  it('pendingCallouts returns only unresolved, ended callouts', async () => {
    await insertCallout(db, call('old', 1_800_000_000, 1_800_000_100), true);
    await insertCallout(db, call('done', 1_800_000_000, 1_800_000_100), true);
    await insertCallout(db, call('fresh', 1_800_000_000, 1_800_000_900), true);
    await resolveCallout(db, 'done', 'WIN', 1);
    const rows = await pendingCallouts(db, 60, 1_800_000_200);
    expect(rows.map((r) => r.id)).toEqual(['old']);
    expect(await pendingCallouts(db, 150, 1_800_000_200)).toHaveLength(0);
  });

  it('UPDATE of direction is rejected by trigger', async () => {
    await insertCallout(db, call('c1', 1_800_000_000), true);
    await expectAppendOnly(db.execute(sql`UPDATE callouts SET direction = 'DOWN' WHERE id = 'c1'`));
    await expectAppendOnly(db.execute(sql`UPDATE callouts SET outcome = 'WIN', direction = 'DOWN' WHERE id = 'c1'`));
  });

  describe('record regressions (append-only trigger)', () => {
    it('a set outcome cannot go back to NULL', async () => {
      await insertCallout(db, call('c1', 1_800_000_000), true);
      await resolveCallout(db, 'c1', 'WIN', 1);
      await expectAppendOnly(db.execute(sql`UPDATE callouts SET outcome = NULL WHERE id = 'c1'`));
      await expectAppendOnly(db.execute(sql`UPDATE callouts SET outcome = NULL, resolved_at = NULL, pnl_usd = NULL WHERE id = 'c1'`));
      expect((await calloutById(db, 'c1'))!.outcome).toBe('WIN');
    });

    it('a stored entry fill cannot be overwritten (setEntryFill reports false; a raw UPDATE is rejected)', async () => {
      await insertCallout(db, call('c1', 1_800_000_000), true);
      expect(await setEntryFill(db, 'c1', 0.52, new Date(1_800_000_010_000))).toBe(true);
      expect(await setEntryFill(db, 'c1', 0.4, new Date(1_800_000_020_000))).toBe(false);
      await expectAppendOnly(db.execute(sql`UPDATE callouts SET entry_fill = 0.4 WHERE id = 'c1'`));
      await expectAppendOnly(db.execute(sql`UPDATE callouts SET entry_fill_at = now() WHERE id = 'c1'`));
      expect((await calloutById(db, 'c1'))!.entryFill).toBe(0.52);
    });

    it('a call cannot be flipped public or private, before or after its result', async () => {
      await insertCallout(db, call('paper', 1_800_000_000), false);
      await insertCallout(db, call('pub', 1_800_000_000), true);
      await expectAppendOnly(db.execute(sql`UPDATE callouts SET public = true WHERE id = 'paper'`));
      await expectAppendOnly(db.execute(sql`UPDATE callouts SET public = false WHERE id = 'pub'`));
      await resolveCallout(db, 'pub', 'LOSS', -100);
      await expectAppendOnly(db.execute(sql`UPDATE callouts SET public = false WHERE id = 'pub'`));
      expect((await calloutById(db, 'paper'))!.public).toBe(false);
      expect((await calloutById(db, 'pub'))!.public).toBe(true);
    });

    it('every record table refuses TRUNCATE (statement-level trigger), and the rows stay', async () => {
      await insertCallout(db, call('c1', 1_800_000_000), true);
      for (const t of ['callouts', 'callout_events', 'hidden_signals', 'scalp_results', 'daily_hashes']) {
        await expectAppendOnly(db.execute(sql.raw(`TRUNCATE ${t} CASCADE`)));
      }
      await expectAppendOnly(db.execute(sql`TRUNCATE callouts, bars_1s`));
      expect(await calloutById(db, 'c1')).not.toBeNull();
      // The cleanup above re-enabled every guard it disabled.
      const off = await db.execute(sql`SELECT tgname FROM pg_trigger WHERE tgname LIKE '%_no_truncate' AND tgenabled = 'D'`);
      expect([...off]).toEqual([]);
    });
  });

  it('allowed fields cannot be overwritten once set', async () => {
    await insertCallout(db, call('c1', 1_800_000_000), true);
    await resolveCallout(db, 'c1', 'WIN', 1);
    await expectAppendOnly(db.execute(sql`UPDATE callouts SET outcome = 'LOSS' WHERE id = 'c1'`));
  });

  it('DELETE is rejected', async () => {
    await insertCallout(db, call('c1', 1_800_000_000), true);
    await expectAppendOnly(db.execute(sql`DELETE FROM callouts WHERE id = 'c1'`));
  });

  it('planFor defaults to free', async () => {
    const uid = '00000000-0000-4000-8000-000000000001';
    expect(await planFor(db, uid)).toBe('free');
    await db.insert(profiles).values({ userId: uid, plan: 'pro' });
    expect(await planFor(db, uid)).toBe('pro');
    await db.execute(sql`UPDATE profiles SET plan_until = now() - interval '1 day'`);
    expect(await planFor(db, uid)).toBe('free');
  });

  it('setFeedHealth / setEngineHeartbeat upsert engine_state', async () => {
    const read = async (key: string) =>
      (await db.select().from(engineState).where(eq(engineState.key, key)))[0]?.value;
    await setFeedHealth(db, { 'binance-fut': 1, 'binance-spot': null, coinbase: 2, bybit: null });
    await setFeedHealth(db, { 'binance-fut': 5, 'binance-spot': null, coinbase: 6, bybit: 7 });
    expect(await read('feed_health')).toEqual({ 'binance-fut': 5, 'binance-spot': null, coinbase: 6, bybit: 7 });
    await setEngineHeartbeat(db, { at: 1, healthy: true, publicMode: false });
    await setEngineHeartbeat(db, { at: 2, healthy: false, publicMode: false });
    expect(await read('engine_heartbeat')).toEqual({ at: 2, healthy: false, publicMode: false });
    expect(await getKillSwitch(db)).toBe(false); // other keys untouched
  });

  it('resolveCallout accepts a NULL pnl (no entry fill)', async () => {
    await insertCallout(db, call('nf', 1_800_000_000), true);
    expect(await resolveCallout(db, 'nf', 'WIN', null)).toBe(true);
    const r = await calloutById(db, 'nf');
    expect(r).toMatchObject({ outcome: 'WIN', pnlUsd: null });
    expect(r?.resolvedAt).toBeInstanceOf(Date);
  });

  it('getKillSwitch defaults false, reads engine_state', async () => {
    expect(await getKillSwitch(db)).toBe(false);
    await db.insert(engineState).values({ key: 'kill_switch', value: true });
    expect(await getKillSwitch(db)).toBe(true);
  });

  it('upsertBars1s overwrites by t; daily hash round trip', async () => {
    await upsertBars1s(db, [{ t: 1, o: 1, h: 2, l: 0.5, c: 1.5, buyVol: 1, sellVol: 2 }]);
    await upsertBars1s(db, [{ t: 1, o: 1, h: 3, l: 0.5, c: 2, buyVol: 5, sellVol: 2 }]);
    const r = await db.execute(sql`SELECT h, buy_vol FROM bars_1s WHERE t = 1`);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ h: 3, buy_vol: 5 });
    expect(await lastDailyHash(db)).toBeNull();
    await insertDailyHash(db, { day: '2027-01-14', prevHash: 'g', hash: 'h1', count: 3 });
    await insertDailyHash(db, { day: '2027-01-15', prevHash: 'h1', hash: 'h2', count: 4 });
    expect((await lastDailyHash(db))?.hash).toBe('h2');
    expect((await lastDailyHash(db))?.githubUrl).toBeNull();
    await setDailyHashUrl(db, '2027-01-15', 'https://u1');
    await setDailyHashUrl(db, '2027-01-15', 'https://u2'); // set once
    expect((await lastDailyHash(db))?.githubUrl).toBe('https://u1');
  });

  it('calloutById and recentResults (settled only, newest first, public/time filters)', async () => {
    await insertCallout(db, call('r1', 1_800_000_000), true);
    await insertCallout(db, call('r2', 1_800_000_100), false);
    await insertCallout(db, call('r3', 1_800_000_200), true);
    await insertCallout(db, call('open', 1_800_000_300), true);
    for (const id of ['r1', 'r2', 'r3']) await resolveCallout(db, id, 'WIN', 10);
    expect((await calloutById(db, 'r2'))?.public).toBe(false);
    expect(await calloutById(db, 'nope')).toBeNull();
    const ids = async (o: Parameters<typeof recentResults>[1]) => (await recentResults(db, o)).map((r) => r.id);
    expect(await ids({ limit: 20, publicOnly: false })).toEqual(['r3', 'r2', 'r1']);
    expect(await ids({ limit: 20, publicOnly: true })).toEqual(['r3', 'r1']);
    expect(await ids({ limit: 1, publicOnly: true })).toEqual(['r3']);
    expect(await ids({ limit: 20, publicOnly: true, publishedBeforeSec: 1_800_000_199 })).toEqual(['r1']);
    expect(await ids({ limit: 20, publicOnly: false, kind: '15m' })).toEqual([]); // all three are 5m calls
    expect(await ids({ limit: 20, publicOnly: false, kind: '5m' })).toEqual(['r3', 'r2', 'r1']);
  });

  it('pushTargets carries the effective plan; deletePushSubscription removes by endpoint', async () => {
    const [pro, lapsed, none] = ['a', 'b', 'c'].map((c) => `${c.repeat(8)}-0000-0000-0000-000000000000`);
    const now = new Date('2027-01-15T00:00:00Z');
    await db.insert(profiles).values([
      { userId: pro!, plan: 'pro', planUntil: new Date('2027-02-01T00:00:00Z') },
      { userId: lapsed!, plan: 'pro', planUntil: new Date('2027-01-01T00:00:00Z') },
    ]);
    const keys = { p256dh: 'k', auth: 'a' };
    await db.insert(pushSubscriptions).values([
      { userId: pro!, endpoint: 'e1', keys, aPlusOnly: true },
      { userId: lapsed!, endpoint: 'e2', keys },
      { userId: none!, endpoint: 'e3', keys },
    ]);
    expect((await pushTargets(db, now)).map((t) => [t.endpoint, t.plan, t.aPlusOnly])).toEqual([
      ['e1', 'pro', true], ['e2', 'free', false], ['e3', 'free', false],
    ]);
    await deletePushSubscription(db, 'e2');
    expect((await pushTargets(db, now)).map((t) => t.endpoint)).toEqual(['e1', 'e3']);
  });

  it('calloutEventList lists a call’s recorded alerts, oldest first', async () => {
    const at = new Date(1_800_000_100_000);
    expect(await calloutEventList(db, 'c1')).toEqual([]);
    await insertEvent(db, 'c1', 'LOCK_IN', new Date(at.getTime() + 5000), 0.92);
    await insertEvent(db, 'c1', 'LOCK_IN', at, 0.9);
    await insertEvent(db, 'c2', 'LOCK_IN', at, 0.91);
    expect(await calloutEventList(db, 'c1')).toEqual([
      { type: 'LOCK_IN', value: 0.9, at },
      { type: 'LOCK_IN', value: 0.92, at: new Date(at.getTime() + 5000) },
    ]);
  });

  it('dailyHashesWithoutUrl lists uncommitted days, oldest first', async () => {
    await insertDailyHash(db, { day: '2027-01-16', prevHash: 'a', hash: 'b', count: 0 });
    await insertDailyHash(db, { day: '2027-01-14', prevHash: 'g', hash: 'a', count: 0 });
    await insertDailyHash(db, { day: '2027-01-15', prevHash: 'a', hash: 'x', count: 0, githubUrl: 'u' });
    expect((await dailyHashesWithoutUrl(db)).map((r) => r.day)).toEqual(['2027-01-14', '2027-01-16']);
  });

  it('recentBars1s returns bars since t, oldest first', async () => {
    const bar = (t: number) => ({ t, o: t, h: t, l: t, c: t, buyVol: 1, sellVol: 2 });
    await upsertBars1s(db, [bar(30), bar(10), bar(20)]);
    expect((await recentBars1s(db, 15)).map((b) => b.t)).toEqual([20, 30]);
  });

  it('prune1s deletes 1s bars older than the cutoff, keeps the rest', async () => {
    const bar = (t: number) => ({ t, o: t, h: t, l: t, c: t, buyVol: 1, sellVol: 2 });
    await upsertBars1s(db, [bar(10), bar(20), bar(30)]);
    await prune1s(db, 20);
    expect((await recentBars1s(db, 0)).map((b) => b.t)).toEqual([20, 30]);
  });

  it('prune1m deletes 1m bars older than the cutoff and nothing else', async () => {
    await db.execute(sql`DELETE FROM bars_1m WHERE t < 1000`);
    const bar = (t: number) => ({ t, o: t, h: t, l: t, c: t, buyVol: 1, sellVol: 2 });
    for (const t of [60, 120, 180]) await insertBar1m(db, bar(t));
    await insertCallout(db, call('kept', 100), true);
    await prune1m(db, 120);
    const left = await db.execute(sql`SELECT t FROM bars_1m WHERE t < 1000 ORDER BY t`);
    expect([...left].map((r) => Number((r as { t: number }).t))).toEqual([120, 180]);
    expect(await calloutById(db, 'kept')).not.toBeNull();
    await db.execute(sql`DELETE FROM bars_1m WHERE t < 1000`);
  });
});
