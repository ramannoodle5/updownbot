import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MIGRATIONS_FOLDER, runMigrations } from '../src/db/migrate.ts';

/** Every migration drizzle knows about (generated and custom). */
const journalEntries = (JSON.parse(readFileSync(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8')) as {
  entries: unknown[];
}).entries.length;

/** Same server as DATABASE_URL, but a database created (and dropped) by this test. */
function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

describe.skipIf(!process.env.DATABASE_URL)('runMigrations', () => {
  const name = `dexup_migrate_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  const url = withDatabase(process.env.DATABASE_URL!, name);
  let sql: postgres.Sql;

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE ${name}`);
    sql = postgres(url, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    await sql.end();
    await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  });

  it('applies every migration to a fresh database, including the append-only trigger', async () => {
    const applied = await runMigrations(url, { log: () => {} });
    expect(journalEntries).toBeGreaterThanOrEqual(3);
    expect(applied).toBe(journalEntries);

    const tables = await sql<{ tablename: string }[]>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`;
    expect(tables.map((t) => t.tablename)).toEqual(expect.arrayContaining(['callouts', 'profiles', 'engine_state']));

    const triggers = await sql<{ tgname: string }[]>`
      SELECT tgname FROM pg_trigger WHERE tgrelid = 'callouts'::regclass AND NOT tgisinternal ORDER BY tgname`;
    expect(triggers.map((t) => t.tgname)).toEqual(['callouts_append_only_del', 'callouts_append_only_upd', 'callouts_no_truncate']);
    // Every table of the record refuses TRUNCATE (0003), as a statement-level BEFORE trigger.
    const guards = await sql<{ table: string }[]>`
      SELECT c.relname AS table FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE t.tgname LIKE '%_no_truncate' AND NOT t.tgisinternal ORDER BY c.relname`;
    expect(guards.map((g) => g.table)).toEqual(['callout_events', 'callouts', 'daily_hashes', 'hidden_signals', 'scalp_results']);
    await expect(sql`TRUNCATE hidden_signals`).rejects.toThrow(/append-only: TRUNCATE is not allowed/);

    await sql`INSERT INTO callouts (id, kind, slug, window_start, window_end, published_at, direction, grade, p, agree,
      reasons, ask_at_publish, max_price, edge, price_to_beat, model_version, votes, public)
      VALUES ('c1', '5m', 's', 0, 300, now(), 'UP', 'A', 0.66, 0.7, '[]', 0.5, 0.58, 0.09, 1, 'v0', '{}', true)`;
    await expect(sql`UPDATE callouts SET direction = 'DOWN' WHERE id = 'c1'`).rejects.toThrow(/append-only/);
  });

  // Supabase serves every public table through its Data API to anyone with the anon key unless RLS
  // is on. A new table needs `ALTER TABLE … ENABLE ROW LEVEL SECURITY` in its migration, or this fails.
  it('every public table has row level security enabled', async () => {
    const tables = await sql<{ tablename: string; rowsecurity: boolean }[]>`
      SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`;
    expect(tables.length).toBeGreaterThan(0);
    expect(tables.filter((t) => !t.rowsecurity).map((t) => t.tablename)).toEqual([]);
  });

  it('is idempotent: a second run applies nothing and changes nothing', async () => {
    const before = await sql`SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`;
    expect(await runMigrations(url, { log: () => {} })).toBe(0);
    const after = await sql`SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`;
    expect(after[0]!.n).toBe(before[0]!.n);
    expect((await sql`SELECT count(*)::int AS n FROM callouts`)[0]!.n).toBe(1);
  });
});
