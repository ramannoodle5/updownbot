import { describe, expect, it } from 'vitest';
import { PG_OPTIONS } from '../src/db/client.ts';

describe('db client timeouts (a hung database must not freeze the engine)', () => {
  it('bounds connecting and idle connections', () => {
    expect(PG_OPTIONS.connect_timeout).toBeGreaterThan(0);
    expect(PG_OPTIONS.connect_timeout).toBeLessThanOrEqual(10);
    expect(PG_OPTIONS.idle_timeout).toBeGreaterThan(0);
  });

  it('does not send statement_timeout as a startup parameter (Supabase pooler / PgBouncer reject it)', () => {
    expect(PG_OPTIONS).not.toHaveProperty('connection');
  });
});
