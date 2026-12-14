import { describe, expect, it } from 'vitest';
import { WEB_PG_OPTIONS } from '../src/lib/db/client';

describe('web db client timeouts', () => {
  it('uses the engine bounds (connect, idle; no statement_timeout startup parameter) without prepared statements', () => {
    expect(WEB_PG_OPTIONS).toMatchObject({
      prepare: false,
      connect_timeout: 10,
      idle_timeout: 30,
    });
    expect(WEB_PG_OPTIONS).not.toHaveProperty('connection');
  });
});
