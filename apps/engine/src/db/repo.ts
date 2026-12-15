import type { PublishedCall, Venue } from '@dexup/core';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, sql } from 'drizzle-orm';
import type { Db } from './client.ts';
import {
  bars1m, bars1s, calloutEvents, callouts, dailyHashes, engineState, hiddenSignals, marketSettlements, profiles, pushSubscriptions, scalpResults,
} from './schema.ts';

export type CalloutRow = typeof callouts.$inferSelect;
export type BarRow = typeof bars1s.$inferInsert;

export async function insertCallout(db: Db, call: PublishedCall, isPublic: boolean): Promise<void> {
  await db.insert(callouts).values({
    id: call.id,
    kind: call.window.kind,
    slug: call.window.slug,
    windowStart: call.window.start,
    windowEnd: call.window.end,
    publishedAt: sql`to_timestamp(${call.publishedSec})` as unknown as Date,
    direction: call.direction,
    grade: call.grade,
    p: call.p,
    agree: call.agree,
    reasons: call.reasons,
    askAtPublish: call.askAtPublish,
    maxPrice: call.maxPrice,
    edge: call.edge,
    priceToBeat: call.priceToBeat,
    modelVersion: call.modelVersion,
    votes: call.votes,
    public: isPublic,
    burstZ: call.burstZ ?? null,
  });
}

export async function setEntryFill(db: Db, id: string, price: number, at: Date): Promise<boolean> {
  const r = await db.update(callouts).set({ entryFill: price, entryFillAt: at })
    .where(and(eq(callouts.id, id), isNull(callouts.entryFill))).returning({ id: callouts.id });
  return r.length > 0;
}

/**
 * Returns true if this call set the outcome; a repeat call is a no-op returning false. `pnlUsd` is
 * null when the call has no 10 s entry fill (ROI is never computed from another price).
 */
export async function resolveCallout(
  db: Db, id: string, outcome: 'WIN' | 'LOSS' | 'VOID', pnlUsd: number | null,
): Promise<boolean> {
  const r = await db.update(callouts).set({ outcome, pnlUsd, resolvedAt: new Date() })
    .where(and(eq(callouts.id, id), isNull(callouts.outcome))).returning({ id: callouts.id });
  return r.length > 0;
}

/** Polymarket's official price to beat and final price of a settled window (first write wins). */
export async function recordSettlement(db: Db, slug: string, priceToBeat: number, finalPrice: number): Promise<void> {
  await db.insert(marketSettlements).values({ slug, priceToBeat, finalPrice }).onConflictDoNothing();
}

export async function insertEvent(db: Db, calloutId: string, type: 'LOCK_IN' | 'EXIT', at: Date, value: number): Promise<void> {
  await db.insert(calloutEvents).values({ calloutId, type, at, value });
}

export async function insertHidden(db: Db, row: typeof hiddenSignals.$inferInsert): Promise<void> {
  await db.insert(hiddenSignals).values(row);
}

export async function insertScalp(db: Db, row: typeof scalpResults.$inferInsert): Promise<void> {
  await db.insert(scalpResults).values(row).onConflictDoNothing();
}

export async function pendingCallouts(db: Db, olderThanSec: number, nowSec = Math.floor(Date.now() / 1000)): Promise<CalloutRow[]> {
  return db.select().from(callouts)
    .where(and(isNull(callouts.outcome), lte(callouts.windowEnd, nowSec - olderThanSec)))
    .orderBy(asc(callouts.id));
}

export async function upsertBars1s(db: Db, bars: BarRow[]): Promise<void> {
  if (bars.length === 0) return;
  await db.insert(bars1s).values(bars).onConflictDoUpdate({
    target: bars1s.t,
    set: {
      o: sql`excluded.o`, h: sql`excluded.h`, l: sql`excluded.l`, c: sql`excluded.c`,
      buyVol: sql`excluded.buy_vol`, sellVol: sql`excluded.sell_vol`,
    },
  });
}

/** 1s bars with t >= sinceSec, oldest first (warms the runner's buffer after a restart). */
export async function recentBars1s(db: Db, sinceSec: number): Promise<BarRow[]> {
  return db.select().from(bars1s).where(gte(bars1s.t, sinceSec)).orderBy(asc(bars1s.t));
}

export async function insertBar1m(db: Db, bar: BarRow): Promise<void> {
  await db.insert(bars1m).values(bar).onConflictDoNothing();
}

/** Deletes 1s bars with t < beforeSec (the engine's pruner calls this hourly). */
export async function prune1s(db: Db, beforeSec: number): Promise<void> {
  await db.delete(bars1s).where(lt(bars1s.t, beforeSec));
}

/** Stored 1m bars with t >= sinceSec, oldest first (the runner's 1m warm-up). */
export async function recentBars1m(db: Db, sinceSec: number): Promise<BarRow[]> {
  return db.select().from(bars1m).where(gte(bars1m.t, sinceSec)).orderBy(asc(bars1m.t));
}

/** Deletes 1m bars with t < beforeSec. Price bars only: the call record is never pruned. */
export async function prune1m(db: Db, beforeSec: number): Promise<void> {
  await db.delete(bars1m).where(lt(bars1m.t, beforeSec));
}

export async function calloutsForDay(db: Db, day: string, opts: { publicOnly: boolean }): Promise<CalloutRow[]> {
  const start = new Date(`${day}T00:00:00.000Z`);
  const end = new Date(start.getTime() + 86400_000);
  const conds = [gte(callouts.publishedAt, start), lt(callouts.publishedAt, end)];
  if (opts.publicOnly) conds.push(eq(callouts.public, true));
  return db.select().from(callouts).where(and(...conds)).orderBy(asc(callouts.id));
}

export async function insertDailyHash(db: Db, row: typeof dailyHashes.$inferInsert): Promise<void> {
  await db.insert(dailyHashes).values(row);
}

export async function lastDailyHash(db: Db): Promise<typeof dailyHashes.$inferSelect | null> {
  const r = await db.select().from(dailyHashes).orderBy(sql`${dailyHashes.day} desc`).limit(1);
  return r[0] ?? null;
}

export interface EngineHeartbeat {
  /** epoch ms */
  at: number;
  /** Feeds healthy and kill switch off: callouts can be published. */
  healthy: boolean;
  publicMode: boolean;
  /** Local clock minus exchange time, incl. network latency (ms), as the bar clock measures it. */
  clockOffsetMs?: number;
  /** Share of trades dropped as late over the last 10 s. */
  lateRatio?: number;
}

async function setEngineState(db: Db, key: string, value: unknown): Promise<void> {
  await db.insert(engineState).values({ key, value })
    .onConflictDoUpdate({ target: engineState.key, set: { value: sql`excluded.value` } });
}

/** engine_state `feed_health`: last message epoch ms per venue (null = never seen). */
export async function setFeedHealth(db: Db, lastSeen: Record<Venue, number | null>): Promise<void> {
  await setEngineState(db, 'feed_health', lastSeen);
}

/** engine_state `engine_heartbeat`. */
export async function setEngineHeartbeat(db: Db, hb: EngineHeartbeat): Promise<void> {
  await setEngineState(db, 'engine_heartbeat', hb);
}

export async function getKillSwitch(db: Db): Promise<boolean> {
  const r = await db.select().from(engineState).where(eq(engineState.key, 'kill_switch')).limit(1);
  return r[0]?.value === true;
}

/** 'pro' while the user's subscription is active; 'free' means no active subscription (there is no free tier). */
export async function planFor(db: Db, userId: string, now = new Date()): Promise<'free' | 'pro'> {
  const r = await db.select().from(profiles).where(eq(profiles.userId, userId)).limit(1);
  const p = r[0];
  return p ? effectivePlan(p.plan, p.planUntil, now) : 'free';
}

/** Pro only while planUntil (if set) is in the future. */
function effectivePlan(plan: string | null, planUntil: Date | null, now: Date): 'free' | 'pro' {
  if (plan !== 'pro') return 'free';
  return planUntil && planUntil <= now ? 'free' : 'pro';
}

/** Every push subscription with its owner's effective plan. */
export async function pushTargets(db: Db, now = new Date()): Promise<{
  endpoint: string; keys: { p256dh: string; auth: string }; aPlusOnly: boolean; minBurst: number; userId: string; plan: 'free' | 'pro';
}[]> {
  const r = await db.select({
    endpoint: pushSubscriptions.endpoint, keys: pushSubscriptions.keys, aPlusOnly: pushSubscriptions.aPlusOnly,
    minBurst: pushSubscriptions.minBurst,
    userId: pushSubscriptions.userId, plan: profiles.plan, planUntil: profiles.planUntil,
  }).from(pushSubscriptions).leftJoin(profiles, eq(profiles.userId, pushSubscriptions.userId))
    .orderBy(asc(pushSubscriptions.id));
  return r.map(({ plan, planUntil, ...t }) => ({ ...t, plan: effectivePlan(plan, planUntil, now) }));
}

export async function deletePushSubscription(db: Db, endpoint: string): Promise<void> {
  await db.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint));
}

export async function calloutById(db: Db, id: string): Promise<CalloutRow | null> {
  const r = await db.select().from(callouts).where(eq(callouts.id, id)).limit(1);
  return r[0] ?? null;
}

/** Settled callouts, newest first. `publishedBeforeSec` keeps only calls published at or before it. */
export async function recentResults(
  db: Db,
  opts: { limit: number; publicOnly: boolean; publishedBeforeSec?: number; kind?: '5m' | '15m' },
): Promise<CalloutRow[]> {
  const conds = [isNotNull(callouts.outcome)];
  if (opts.publicOnly) conds.push(eq(callouts.public, true));
  if (opts.kind) conds.push(eq(callouts.kind, opts.kind));
  if (opts.publishedBeforeSec !== undefined) conds.push(lte(callouts.publishedAt, new Date(opts.publishedBeforeSec * 1000)));
  return db.select().from(callouts).where(and(...conds)).orderBy(desc(callouts.publishedAt)).limit(opts.limit);
}

/** Records where a day's hash was committed (set once). */
export async function setDailyHashUrl(db: Db, day: string, url: string): Promise<void> {
  await db.update(dailyHashes).set({ githubUrl: url }).where(and(eq(dailyHashes.day, day), isNull(dailyHashes.githubUrl)));
}

/** A call's recorded alerts, oldest first (a resume restores them, so none repeats). Old rows may hold WARNING. */
export async function calloutEventList(db: Db, calloutId: string): Promise<{ type: 'WARNING' | 'LOCK_IN' | 'EXIT'; value: number; at: Date }[]> {
  return db.select({ type: calloutEvents.type, value: calloutEvents.value, at: calloutEvents.at })
    .from(calloutEvents).where(eq(calloutEvents.calloutId, calloutId)).orderBy(asc(calloutEvents.at), asc(calloutEvents.id));
}

/** The early exit (first EXIT event) of each of these calls that has one: when (unix s) and the bid. */
export async function calloutExits(db: Db, calloutIds: readonly string[]): Promise<Map<string, { ts: number; value: number }>> {
  const out = new Map<string, { ts: number; value: number }>();
  if (calloutIds.length === 0) return out;
  const rows = await db.select({ id: calloutEvents.calloutId, value: calloutEvents.value, at: calloutEvents.at })
    .from(calloutEvents).where(and(inArray(calloutEvents.calloutId, [...calloutIds]), eq(calloutEvents.type, 'EXIT')))
    .orderBy(asc(calloutEvents.at), asc(calloutEvents.id));
  for (const r of rows) if (!out.has(r.id)) out.set(r.id, { ts: Math.floor(r.at.getTime() / 1000), value: r.value });
  return out;
}

/** Stored daily hashes whose GitHub commit has not succeeded yet, oldest first. */
export async function dailyHashesWithoutUrl(db: Db): Promise<(typeof dailyHashes.$inferSelect)[]> {
  return db.select().from(dailyHashes).where(isNull(dailyHashes.githubUrl)).orderBy(asc(dailyHashes.day));
}
