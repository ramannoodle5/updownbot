import { resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

/** apps/engine/drizzle: the generated migrations plus the custom ones (append-only trigger, RLS). */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../drizzle', import.meta.url));

async function appliedCount(sql: postgres.Sql): Promise<number> {
  const [exists] = await sql<{ ok: boolean }[]>`SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS ok`;
  if (!exists?.ok) return 0;
  const [row] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`;
  return row?.n ?? 0;
}

/**
 * Applies every pending migration in order, each tracked in `drizzle.__drizzle_migrations` (the
 * same table `drizzle-kit migrate` uses), so running it again is a no-op. Returns how many ran.
 */
export async function runMigrations(
  url: string,
  opts: { folder?: string; log?: (msg: string) => void } = {},
): Promise<number> {
  const log = opts.log ?? ((m: string) => console.log(`[migrate] ${m}`));
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const before = await appliedCount(sql);
    await migrate(drizzle(sql), { migrationsFolder: opts.folder ?? MIGRATIONS_FOLDER });
    const ran = (await appliedCount(sql)) - before;
    log(ran ? `applied ${ran} migration(s)` : 'database is up to date');
    return ran;
  } finally {
    await sql.end();
  }
}

/** CLI: `npm run db:migrate` (reads DATABASE_URL, from ./.env if present). */
async function cli(): Promise<void> {
  if (typeof process.loadEnvFile === 'function') {
    try {
      process.loadEnvFile();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  await runMigrations(url);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  cli().catch((err) => {
    console.error(`[migrate] failed: ${(err as Error)?.message ?? String(err)}`);
    process.exit(1);
  });
}
