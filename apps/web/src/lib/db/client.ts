import 'server-only';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { PG_OPTIONS } from '../../../../engine/src/db/client.ts';
import * as schema from './schema';

/** The engine's bounds (connect 10 s, idle 30 s; statement_timeout is a role setting, not a startup parameter); no prepared statements (pooler-safe). */
export const WEB_PG_OPTIONS = { ...PG_OPTIONS, prepare: false } as const;

export type WebDb = ReturnType<typeof drizzle<typeof schema>>;

let cached: WebDb | null | undefined;

/** Shared Postgres connection, or null when DATABASE_URL is not set (dev without a DB). */
export function getDb(): WebDb | null {
  if (cached !== undefined) return cached;
  const url = process.env.DATABASE_URL;
  if (!url) {
    cached = null;
    return cached;
  }
  const sql = postgres(url, WEB_PG_OPTIONS);
  cached = drizzle(sql, { schema });
  return cached;
}
