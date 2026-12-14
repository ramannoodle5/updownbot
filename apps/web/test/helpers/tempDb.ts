import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from '../../src/lib/db/schema';
import type { WebDb } from '../../src/lib/db/client';

const MIGRATIONS = join(fileURLToPath(new URL('.', import.meta.url)), '../../../engine/drizzle');

/**
 * A throwaway Postgres schema with the engine's migrations applied, so web DB tests never
 * touch (or TRUNCATE) the shared `public` tables other test files use concurrently.
 */
export async function createTempDb(url: string): Promise<{ db: WebDb; close: () => Promise<void> }> {
  const name = `webtest_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = postgres(url, { max: 1, onnotice: () => {} });
  await admin.unsafe(`CREATE SCHEMA ${name}`);
  const sql = postgres(url, { max: 2, onnotice: () => {}, connection: { search_path: name } });
  const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    for (const stmt of readFileSync(join(MIGRATIONS, f), 'utf8').split('--> statement-breakpoint')) {
      if (stmt.trim()) await sql.unsafe(stmt);
    }
  }
  return {
    db: drizzle(sql, { schema }),
    close: async () => {
      await sql.end();
      await admin.unsafe(`DROP SCHEMA ${name} CASCADE`);
      await admin.end();
    },
  };
}
