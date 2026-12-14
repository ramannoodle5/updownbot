import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** /api/push/subscribe is a cookie-authenticated write: a cross-site page must not be able to call it. */
const PRO = { userId: '00000000-0000-4000-8000-0000000000b1', plan: 'pro' as const, isAdmin: false };
const body = JSON.stringify({ subscription: { endpoint: 'https://push.test/e1', keys: { p256dh: 'k', auth: 'a' } }, aPlusOnly: false });

const req = (method: 'POST' | 'DELETE', headers: Record<string, string>, payload = body) =>
  new Request('http://localhost:3000/api/push/subscribe', { method, body: payload, headers: { 'content-type': 'application/json', ...headers } });

let getDb: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.resetModules();
  getDb = vi.fn(() => null);
  vi.doMock('../src/lib/auth', () => ({ getSessionPlan: async () => PRO }));
  vi.doMock('../src/lib/db/client', () => ({ getDb }));
});
afterEach(() => {
  vi.doUnmock('../src/lib/auth');
  vi.doUnmock('../src/lib/db/client');
});

describe('POST/DELETE /api/push/subscribe: same origin only', () => {
  it('refuses another origin or no Origin header with 403, before touching the database', async () => {
    const { POST, DELETE } = await import('../src/app/api/push/subscribe/route');
    for (const headers of [{ origin: 'https://evil.test' }, {}, { origin: 'null' }] as Record<string, string>[]) {
      expect((await POST(req('POST', headers))).status).toBe(403);
      expect((await DELETE(req('DELETE', headers, JSON.stringify({ endpoint: 'https://push.test/e1' })))).status).toBe(403);
    }
    expect(getDb).not.toHaveBeenCalled();
  });

  it('a same-origin request goes through to the usual checks', async () => {
    const { POST } = await import('../src/app/api/push/subscribe/route');
    const res = await POST(req('POST', { origin: 'http://localhost:3000' }));
    expect(res.status).toBe(503); // passed the origin and plan checks; no database in this test
    expect(getDb).toHaveBeenCalled();
  });
});
