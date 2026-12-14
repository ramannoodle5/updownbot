import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ENV = ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'ADMIN_EMAILS', 'DATABASE_URL'] as const;
const saved: Record<string, string | undefined> = {};

let currentUser: { id: string; email?: string } | null = null;
const createServerClient = vi.fn(() => ({
  auth: { getUser: async () => ({ data: { user: currentUser }, error: null }) },
}));

beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k];
  for (const k of ENV) delete process.env[k];
  currentUser = null;
  createServerClient.mockClear();
  vi.resetModules();
  vi.doMock('@supabase/ssr', () => ({ createServerClient, createBrowserClient: vi.fn() }));
  vi.doMock('next/headers', () => ({ cookies: async () => ({ getAll: () => [], set: () => {} }) }));
});

afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.doUnmock('@supabase/ssr');
  vi.doUnmock('next/headers');
  vi.doUnmock('../src/lib/db/client');
  vi.doUnmock('../../engine/src/db/repo.ts');
  vi.doUnmock('../src/lib/auth');
  vi.doUnmock('../src/lib/payments');
});

function configure() {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.test';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-test-key';
}

describe('getSessionPlan', () => {
  it('without Supabase env → anonymous free, never admin', async () => {
    process.env.ADMIN_EMAILS = 'owner@dexup.test';
    const { getSessionPlan } = await import('../src/lib/auth');
    await expect(getSessionPlan()).resolves.toEqual({ userId: null, plan: 'free', isAdmin: false });
    expect(createServerClient).not.toHaveBeenCalled();
  });

  it('signed-in user: plan from profiles, admin from ADMIN_EMAILS (case-insensitive)', async () => {
    configure();
    process.env.ADMIN_EMAILS = 'someone@else.test, Owner@DexUp.test';
    currentUser = { id: 'u-1', email: 'owner@dexup.test' };
    const planFor = vi.fn().mockResolvedValue('pro');
    vi.doMock('../src/lib/db/client', () => ({ getDb: () => ({ db: true }) }));
    vi.doMock('../../engine/src/db/repo.ts', () => ({ planFor }));
    const { getSessionPlan } = await import('../src/lib/auth');
    await expect(getSessionPlan()).resolves.toEqual({ userId: 'u-1', plan: 'pro', isAdmin: true });
    expect(planFor).toHaveBeenCalledWith({ db: true }, 'u-1');
  });

  it('signed-in non-admin without a DB → free', async () => {
    configure();
    process.env.ADMIN_EMAILS = 'owner@dexup.test';
    currentUser = { id: 'u-2', email: 'user@dexup.test' };
    vi.doMock('../src/lib/db/client', () => ({ getDb: () => null }));
    const { getSessionPlan } = await import('../src/lib/auth');
    await expect(getSessionPlan()).resolves.toEqual({ userId: 'u-2', plan: 'free', isAdmin: false });
  });
});

describe('proxy (route protection)', () => {
  const req = (path: string) => new NextRequest(new URL(path, 'http://localhost:3000'));

  it('without Supabase env, protected pages pass through (they show a setup notice)', async () => {
    const { proxy } = await import('../src/proxy');
    const res = await proxy(req('/app'));
    expect(res.headers.get('location')).toBeNull();
    expect(res.status).toBe(200);
  });

  it('redirects signed-out visitors of /app, /account and /admin to /login with next', async () => {
    configure();
    const { proxy } = await import('../src/proxy');
    for (const path of ['/app', '/account', '/admin', '/admin/x']) {
      const res = await proxy(req(path));
      expect(res.status).toBe(307);
      const loc = new URL(res.headers.get('location')!);
      expect(loc.pathname).toBe('/login');
      expect(loc.searchParams.get('next')).toBe(path);
    }
  });

  it('lets signed-in users through and leaves public pages alone', async () => {
    configure();
    const { proxy } = await import('../src/proxy');
    expect((await proxy(req('/results'))).headers.get('location')).toBeNull();
    currentUser = { id: 'u-1', email: 'a@b.test' };
    expect((await proxy(req('/app'))).headers.get('location')).toBeNull();
  });
});

describe('POST /api/checkout', () => {
  const form = (priceKey: string) => {
    const body = new FormData();
    body.set('priceKey', priceKey);
    return new Request('http://localhost:3000/api/checkout', { method: 'POST', body });
  };

  it('signed out → login, then back to pricing', async () => {
    vi.doMock('../src/lib/auth', () => ({ getSessionPlan: async () => ({ userId: null, plan: 'free', isAdmin: false }) }));
    const { POST } = await import('../src/app/api/checkout/route');
    const res = await POST(form('pro_monthly'));
    expect(res.status).toBe(303);
    expect(new URL(res.headers.get('location')!).pathname).toBe('/login');
    expect(new URL(res.headers.get('location')!).searchParams.get('next')).toBe('/pricing');
  });

  it('signed in → 303 to the provider checkout URL', async () => {
    const checkoutUrl = vi.fn().mockResolvedValue('https://checkout.stripe.test/s');
    vi.doMock('../src/lib/auth', () => ({ getSessionPlan: async () => ({ userId: 'u-1', plan: 'free', isAdmin: false }) }));
    vi.doMock('../src/lib/payments', async (orig) => ({
      ...(await orig<typeof import('../src/lib/payments')>()),
      getPaymentProvider: () => ({ checkoutUrl }),
    }));
    const { POST } = await import('../src/app/api/checkout/route');
    const res = await POST(form('pro_yearly'));
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://checkout.stripe.test/s');
    expect(checkoutUrl).toHaveBeenCalledWith('u-1', 'pro_yearly');
  });

  it('unknown price key → 400', async () => {
    vi.doMock('../src/lib/auth', () => ({ getSessionPlan: async () => ({ userId: 'u-1', plan: 'free', isAdmin: false }) }));
    const { POST } = await import('../src/app/api/checkout/route');
    expect((await POST(form('lifetime'))).status).toBe(400);
  });
});
