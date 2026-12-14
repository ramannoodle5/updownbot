import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema.ts';

export type Db = ReturnType<typeof drizzle<typeof schema>>;

/**
 * Connection options shared by the engine and the web (the web adds `prepare: false`). A hung or
 * unreachable database must fail fast instead of freezing the 1 Hz loop: connecting gives up after
 * 10 s, idle connections close after 30 s, and the server cancels any statement after 5 s.
 */
export const PG_OPTIONS = {
  max: 5,
  onnotice: () => {},
  /** Seconds. */
  connect_timeout: 10,
  /** Seconds. */
  idle_timeout: 30,
  /** Startup parameters: milliseconds. */
  connection: { statement_timeout: 5000 },
} satisfies postgres.Options<Record<string, never>>;

export function createDb(url: string): { db: Db; close: () => Promise<void> } {
  const sql = postgres(url, { ...PG_OPTIONS });
  return { db: drizzle(sql, { schema }), close: () => sql.end() };
}
