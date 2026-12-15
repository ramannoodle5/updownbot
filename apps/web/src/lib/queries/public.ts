import 'server-only';
import { and, count, desc, eq, gte, inArray, isNotNull, lte, type SQL } from 'drizzle-orm';
import type { WebDb } from '../db/client';
import { callouts, dailyHashes, marketSettlements } from '../db/schema';
import type { TodayRow } from '../dash';
import { SHOWN_GRADES, type ShownGrade, type StatRow } from '../stats';

/**
 * Which record a query reads. `public` (the default) is the public track record. `practice` is the
 * paper-mode calls (public = false), shown only to admins while DexUp runs in practice mode
 * (see practiceView in access.ts); it never reaches visitors, the results API, CSV or share cards.
 */
export type RecordScope = 'public' | 'practice';

/**
 * The only path from the database to public pages, the results API, CSV and share cards.
 * Every query here is limited to settled public calls of a shown grade whose market window has
 * already ended, so the public record can never show a call that is still live (live calls are
 * for subscribers only). It never reads scalp results, hidden signals or indicator votes.
 */

export interface PublicCall {
  id: string;
  kind: string;
  slug: string;
  windowStart: number;
  windowEnd: number;
  publishedAt: Date;
  direction: 'UP' | 'DOWN';
  grade: ShownGrade;
  p: number;
  agree: number;
  reasons: string[];
  askAtPublish: number;
  maxPrice: number;
  edge: number;
  /** The price to beat shown when the call was made (Polymarket's, or our estimate if it was not out yet). */
  priceToBeat: number;
  /** Polymarket's official price to beat and final price, which decided the result; null until recorded. */
  officialPriceToBeat: number | null;
  finalPrice: number | null;
  modelVersion: string;
  entryFill: number | null;
  outcome: 'WIN' | 'LOSS' | 'VOID' | null;
  resolvedAt: Date | null;
  pnlUsd: number | null;
}

const cols = {
  id: callouts.id,
  kind: callouts.kind,
  slug: callouts.slug,
  windowStart: callouts.windowStart,
  windowEnd: callouts.windowEnd,
  publishedAt: callouts.publishedAt,
  direction: callouts.direction,
  grade: callouts.grade,
  p: callouts.p,
  agree: callouts.agree,
  reasons: callouts.reasons,
  askAtPublish: callouts.askAtPublish,
  maxPrice: callouts.maxPrice,
  edge: callouts.edge,
  priceToBeat: callouts.priceToBeat,
  modelVersion: callouts.modelVersion,
  entryFill: callouts.entryFill,
  outcome: callouts.outcome,
  resolvedAt: callouts.resolvedAt,
  pnlUsd: callouts.pnlUsd,
  officialPriceToBeat: marketSettlements.priceToBeat,
  finalPrice: marketSettlements.finalPrice,
};

type Selected = { [K in Exclude<keyof typeof cols, 'officialPriceToBeat' | 'finalPrice'>]: (typeof callouts.$inferSelect)[K] }
  & { officialPriceToBeat?: number | null; finalPrice?: number | null };

/** Callouts with Polymarket's settlement prices (a left join: calls not yet recorded keep nulls). */
const withSettlement = (db: WebDb) =>
  db.select(cols).from(callouts).leftJoin(marketSettlements, eq(marketSettlements.slug, callouts.slug));

/** Copies only the public fields (drops votes, the public flag and anything else). */
export function toPublicCall(r: Selected): PublicCall {
  return {
    id: r.id,
    kind: r.kind,
    slug: r.slug,
    windowStart: r.windowStart,
    windowEnd: r.windowEnd,
    publishedAt: r.publishedAt,
    direction: r.direction === 'DOWN' ? 'DOWN' : 'UP',
    grade: r.grade as ShownGrade,
    p: r.p,
    agree: r.agree,
    reasons: r.reasons,
    askAtPublish: r.askAtPublish,
    maxPrice: r.maxPrice,
    edge: r.edge,
    priceToBeat: r.priceToBeat,
    officialPriceToBeat: r.officialPriceToBeat ?? null,
    finalPrice: r.finalPrice ?? null,
    modelVersion: r.modelVersion,
    entryFill: r.entryFill,
    outcome: r.outcome,
    resolvedAt: r.resolvedAt,
    pnlUsd: r.pnlUsd,
  };
}

function visible(now: Date, scope: RecordScope = 'public'): SQL {
  return and(
    eq(callouts.public, scope === 'public'),
    isNotNull(callouts.outcome),
    lte(callouts.windowEnd, Math.floor(now.getTime() / 1000)),
    inArray(callouts.grade, [...SHOWN_GRADES]),
  )!;
}

export interface CallFilters {
  kind?: '5m' | '15m';
  grade?: ShownGrade;
  model?: string;
  from?: Date;
  to?: Date;
}

function filterConds(f: CallFilters): SQL[] {
  const c: SQL[] = [];
  if (f.kind) c.push(eq(callouts.kind, f.kind));
  if (f.grade) c.push(eq(callouts.grade, f.grade));
  if (f.model) c.push(eq(callouts.modelVersion, f.model));
  if (f.from) c.push(gte(callouts.publishedAt, f.from));
  if (f.to) c.push(lte(callouts.publishedAt, f.to));
  return c;
}

export async function getPublicCall(db: WebDb, id: string, now = new Date(), scope: RecordScope = 'public'): Promise<PublicCall | null> {
  const r = await withSettlement(db).where(and(eq(callouts.id, id), visible(now, scope))).limit(1);
  return r[0] ? toPublicCall(r[0]) : null;
}

export async function listPublicCalls(
  db: WebDb,
  filters: CallFilters,
  paging: { page: number; pageSize: number },
  now = new Date(),
  scope: RecordScope = 'public',
): Promise<{ rows: PublicCall[]; total: number }> {
  const where = and(visible(now, scope), ...filterConds(filters));
  const page = Math.max(1, Math.floor(paging.page));
  const [rows, totals] = await Promise.all([
    withSettlement(db).where(where)
      .orderBy(desc(callouts.publishedAt), desc(callouts.id))
      .limit(paging.pageSize).offset((page - 1) * paging.pageSize),
    db.select({ n: count() }).from(callouts).where(where),
  ]);
  return { rows: rows.map(toPublicCall), total: Number(totals[0]?.n ?? 0) };
}

/**
 * Rows for `summarize` (it re-applies the same visibility rules). In the practice scope the rows
 * are marked `public: true`, meaning "on the record this view shows", so summarize counts them.
 */
export async function publicStatRows(db: WebDb, now = new Date(), scope: RecordScope = 'public'): Promise<StatRow[]> {
  const rows = await db.select({
    public: callouts.public,
    outcome: callouts.outcome,
    pnlUsd: callouts.pnlUsd,
    grade: callouts.grade,
    kind: callouts.kind,
    modelVersion: callouts.modelVersion,
    publishedAt: callouts.publishedAt,
  }).from(callouts).where(visible(now, scope));
  return scope === 'practice' ? rows.map((r) => ({ ...r, public: true })) : rows;
}

/** Latest settled public calls (for the landing page). */
export async function recentPublicCalls(db: WebDb, limit: number, now = new Date()): Promise<PublicCall[]> {
  const rows = await withSettlement(db)
    .where(and(visible(now), isNotNull(callouts.outcome)))
    .orderBy(desc(callouts.publishedAt), desc(callouts.id)).limit(limit);
  return rows.map(toPublicCall);
}

/** Model versions that appear in the public record (for the filter menu). */
export async function publicModelVersions(db: WebDb, now = new Date(), scope: RecordScope = 'public'): Promise<string[]> {
  const rows = await db.selectDistinct({ v: callouts.modelVersion }).from(callouts).where(visible(now, scope));
  return rows.map((r) => r.v).sort();
}

export type DailyHash = typeof dailyHashes.$inferSelect;

export async function listDailyHashes(db: WebDb, limit: number): Promise<DailyHash[]> {
  return db.select().from(dailyHashes).orderBy(desc(dailyHashes.day)).limit(limit);
}

/**
 * Today's (UTC) settled calls of the scope, for the dashboard's "today" line (live results are
 * merged in on the client).
 */
export async function todayPublicResults(db: WebDb, now = new Date(), scope: RecordScope = 'public'): Promise<TodayRow[]> {
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const rows = await db.select({ id: callouts.id, grade: callouts.grade, outcome: callouts.outcome, publishedAt: callouts.publishedAt, burstZ: callouts.burstZ })
    .from(callouts)
    .where(and(visible(now, scope), gte(callouts.publishedAt, dayStart), isNotNull(callouts.outcome)));
  return rows.map((r) => ({ id: r.id, grade: r.grade, outcome: r.outcome, publishedSec: Math.floor(r.publishedAt.getTime() / 1000), public: scope === 'public', burstZ: r.burstZ }));
}
