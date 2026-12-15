/**
 * DexUp's database schema (the web re-exports it). After changing it, run `npm run -w @dexup/engine db:generate`.
 *
 * Every new table needs row level security: add a custom migration (`npx drizzle-kit generate --custom`)
 * with `ALTER TABLE <name> ENABLE ROW LEVEL SECURITY`. Supabase serves every `public` table through
 * its Data API to anyone holding the (browser-visible) anon key unless RLS is on. The engine and web
 * connect as the table owner, which RLS does not restrict. test/migrate.test.ts fails otherwise.
 */
import {
  boolean, date, doublePrecision, index, integer, jsonb, pgTable, primaryKey, serial, text, timestamp, uuid,
} from 'drizzle-orm/pg-core';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const callouts = pgTable('callouts', {
  id: text('id').primaryKey(),
  kind: text('kind').notNull(),
  slug: text('slug').notNull(),
  windowStart: integer('window_start').notNull(),
  windowEnd: integer('window_end').notNull(),
  publishedAt: ts('published_at').notNull(),
  direction: text('direction').notNull(),
  grade: text('grade').notNull(),
  p: doublePrecision('p').notNull(),
  agree: doublePrecision('agree').notNull(),
  reasons: jsonb('reasons').$type<string[]>().notNull(),
  askAtPublish: doublePrecision('ask_at_publish').notNull(),
  maxPrice: doublePrecision('max_price').notNull(),
  edge: doublePrecision('edge').notNull(),
  priceToBeat: doublePrecision('price_to_beat').notNull(),
  modelVersion: text('model_version').notNull(),
  votes: jsonb('votes').$type<Record<string, number>>().notNull(),
  entryFill: doublePrecision('entry_fill'),
  entryFillAt: ts('entry_fill_at'),
  outcome: text('outcome').$type<'WIN' | 'LOSS' | 'VOID'>(),
  resolvedAt: ts('resolved_at'),
  pnlUsd: doublePrecision('pnl_usd'),
  public: boolean('public').notNull(),
  /** 5m burst calls: the burst's size in normal minutes (unsigned); null for model calls. */
  burstZ: doublePrecision('burst_z'),
}, (t) => [index('callouts_published_at_idx').on(t.publishedAt), index('callouts_pending_idx').on(t.windowEnd)]);

/**
 * Polymarket's own numbers for a settled window (`eventMetadata` of its Up/Down event): the official
 * price to beat and final price (Chainlink's 60 s BTC/USD TWAP at the start and the end), which
 * decide the result. Written once at settlement; callouts keep the price shown when the call was made.
 */
export const marketSettlements = pgTable('market_settlements', {
  slug: text('slug').primaryKey(),
  priceToBeat: doublePrecision('price_to_beat').notNull(),
  finalPrice: doublePrecision('final_price').notNull(),
  recordedAt: ts('recorded_at').notNull().defaultNow(),
});

export const calloutEvents = pgTable('callout_events', {
  id: serial('id').primaryKey(),
  calloutId: text('callout_id').notNull(),
  /** LOCK_IN and EXIT (sell early) are written now; WARNING rows are history (removed 2026-12-14). */
  type: text('type').$type<'WARNING' | 'LOCK_IN' | 'EXIT'>().notNull(),
  at: ts('at').notNull(),
  value: doublePrecision('value').notNull(),
});

export const hiddenSignals = pgTable('hidden_signals', {
  id: serial('id').primaryKey(),
  kind: text('kind').notNull(),
  slug: text('slug').notNull(),
  at: ts('at').notNull(),
  direction: text('direction').notNull(),
  grade: text('grade').notNull(),
  p: doublePrecision('p').notNull(),
  agree: doublePrecision('agree').notNull(),
  edge: doublePrecision('edge'),
  reason: text('reason').notNull(),
});

export const scalpResults = pgTable('scalp_results', {
  calloutId: text('callout_id').notNull(),
  ruleId: text('rule_id').notNull(),
  entry: doublePrecision('entry').notNull(),
  exit: doublePrecision('exit').notNull(),
  reason: text('reason').notNull(),
  pnlUsd: doublePrecision('pnl_usd').notNull(),
}, (t) => [primaryKey({ columns: [t.calloutId, t.ruleId] })]);

const barCols = {
  t: integer('t').primaryKey(),
  o: doublePrecision('o').notNull(),
  h: doublePrecision('h').notNull(),
  l: doublePrecision('l').notNull(),
  c: doublePrecision('c').notNull(),
  buyVol: doublePrecision('buy_vol').notNull(),
  sellVol: doublePrecision('sell_vol').notNull(),
};
export const bars1s = pgTable('bars_1s', { ...barCols });
export const bars1m = pgTable('bars_1m', { ...barCols });

export const dailyHashes = pgTable('daily_hashes', {
  day: date('day', { mode: 'string' }).primaryKey(),
  prevHash: text('prev_hash').notNull(),
  hash: text('hash').notNull(),
  count: integer('count').notNull(),
  githubUrl: text('github_url'),
});

export const profiles = pgTable('profiles', {
  userId: uuid('user_id').primaryKey(),
  plan: text('plan').$type<'free' | 'pro'>().notNull().default('free'),
  planUntil: ts('plan_until'),
  stripeCustomerId: text('stripe_customer_id'),
});

export const pushSubscriptions = pgTable('push_subscriptions', {
  id: serial('id').primaryKey(),
  userId: uuid('user_id').notNull(),
  endpoint: text('endpoint').notNull().unique(),
  keys: jsonb('keys').$type<{ p256dh: string; auth: string }>().notNull(),
  aPlusOnly: boolean('a_plus_only').notNull().default(false),
  /** The user's burst slider: 5m burst calls smaller than this send no push. */
  minBurst: doublePrecision('min_burst').notNull().default(1),
});

export const engineState = pgTable('engine_state', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
});
