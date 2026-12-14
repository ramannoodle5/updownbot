import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createDb, PG_OPTIONS } from '../src/db/client.ts';

describe('db client timeouts (a hung database must not freeze the engine)', () => {
  it('bounds connecting, idle connections and every statement', () => {
    expect(PG_OPTIONS.connect_timeout).toBeGreaterThan(0);
    expect(PG_OPTIONS.connect_timeout).toBeLessThanOrEqual(10);
    expect(PG_OPTIONS.idle_timeout).toBeGreaterThan(0);
    expect(PG_OPTIONS.connection).toEqual({ statement_timeout: 5000 });
  });

  it.skipIf(!process.env.DATABASE_URL)('the server sees statement_timeout = 5s and cancels a slower statement', async () => {
    const { db, close } = createDb(process.env.DATABASE_URL!);
    try {
      const rows = await db.execute<{ statement_timeout: string }>(sql`SHOW statement_timeout`);
      expect(rows[0]!.statement_timeout).toBe('5s');
      const err = await db.execute(sql`SELECT pg_sleep(6)`).then(() => null, (e: Error & { cause?: Error }) => e);
      expect(err?.cause?.message ?? err?.message).toMatch(/statement timeout/);
    } finally {
      await close();
    }
  }, 15_000);
});
