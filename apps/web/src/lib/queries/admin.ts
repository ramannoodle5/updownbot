import 'server-only';
import { desc, eq, sql } from 'drizzle-orm';
import { parseHeartbeat, type Heartbeat } from '../admin';
import type { WebDb } from '../db/client';
import { callouts, engineState, hiddenSignals, scalpResults } from '../db/schema';

/**
 * Admin-only reads. Never import this from public pages or public API routes:
 * it returns paper-mode calls, scalp results and hidden signals.
 */

export const KILL_SWITCH_KEY = 'kill_switch';
/** engine_state key the engine writes every 5 s: { [venue]: epoch ms of the last message, or null }. */
export const FEED_HEALTH_KEY = 'feed_health';
/** engine_state key the engine writes every 5 s: { at: epochMs, healthy: boolean, publicMode: boolean }. */
export const HEARTBEAT_KEY = 'engine_heartbeat';

export async function allCallsForAdmin(db: WebDb) {
  return db.select({
    id: callouts.id, kind: callouts.kind, grade: callouts.grade, p: callouts.p,
    outcome: callouts.outcome, pnlUsd: callouts.pnlUsd, modelVersion: callouts.modelVersion,
    publishedAt: callouts.publishedAt, public: callouts.public,
  }).from(callouts);
}

export async function allScalps(db: WebDb) {
  return db.select({ calloutId: scalpResults.calloutId, ruleId: scalpResults.ruleId, pnlUsd: scalpResults.pnlUsd }).from(scalpResults);
}

export async function lastHidden(db: WebDb, limit = 100) {
  return db.select().from(hiddenSignals).orderBy(desc(hiddenSignals.at), desc(hiddenSignals.id)).limit(limit);
}

async function stateValue(db: WebDb, key: string): Promise<unknown> {
  const r = await db.select().from(engineState).where(eq(engineState.key, key)).limit(1);
  return r[0]?.value ?? null;
}

export async function getKillSwitch(db: WebDb): Promise<boolean> {
  return (await stateValue(db, KILL_SWITCH_KEY)) === true;
}

export async function setKillSwitch(db: WebDb, on: boolean): Promise<void> {
  await db.insert(engineState).values({ key: KILL_SWITCH_KEY, value: on })
    .onConflictDoUpdate({ target: engineState.key, set: { value: on } });
}

export async function getFeedHealth(db: WebDb): Promise<Record<string, number | null>> {
  const v = await stateValue(db, FEED_HEALTH_KEY);
  if (!v || typeof v !== 'object') return {};
  const out: Record<string, number | null> = {};
  for (const [k, t] of Object.entries(v as Record<string, unknown>)) out[k] = typeof t === 'number' ? t : null;
  return out;
}

export async function getHeartbeat(db: WebDb): Promise<Heartbeat | null> {
  return parseHeartbeat(await stateValue(db, HEARTBEAT_KEY));
}

/** Model version of the most recent call per market. */
export async function latestModelVersions(db: WebDb): Promise<Record<string, string>> {
  const rows = await db.execute<{ kind: string; model_version: string }>(
    sql`SELECT DISTINCT ON (kind) kind, model_version FROM ${callouts} ORDER BY kind, published_at DESC`,
  );
  return Object.fromEntries([...rows].map((r) => [r.kind, r.model_version]));
}
