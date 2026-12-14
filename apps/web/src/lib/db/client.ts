import 'server-only';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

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
  const sql = postgres(url, { max: 5, onnotice: () => {}, prepare: false });
  cached = drizzle(sql, { schema });
  return cached;
}
