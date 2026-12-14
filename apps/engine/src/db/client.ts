import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema.ts';

export type Db = ReturnType<typeof drizzle<typeof schema>>;

/**
 * Connection options shared by the engine and the web (the web adds `prepare: false`). A hung or
 * unreachable database must fail fast instead of freezing the 1 Hz loop: connecting gives up after
 * 10 s and idle connections close after 30 s. Statements are bounded by the runner's and the web's
 * client-side timeouts, and by the app role's server-side statement_timeout (DB_STATEMENT_TIMEOUT_MS).
 * It is NOT sent as a startup parameter: Supabase's transaction pooler and PgBouncer reject it. Set it
 * once with `ALTER ROLE <app role> SET statement_timeout = '5s'` (docs/OPERATIONS.md).
 */
export const DB_STATEMENT_TIMEOUT_MS = 5000;

export const PG_OPTIONS = {
  max: 5,
  onnotice: () => {},
  /** Seconds. */
  connect_timeout: 10,
  /** Seconds. */
  idle_timeout: 30,
} satisfies postgres.Options<Record<string, never>>;

export function createDb(url: string): { db: Db; close: () => Promise<void> } {
  const sql = postgres(url, { ...PG_OPTIONS });
  return { db: drizzle(sql, { schema }), close: () => sql.end() };
}
