import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ENV = ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'ADMIN_USER_IDS', 'ADMIN_EMAILS', 'DATABASE_URL'] as const;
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
    process.env.ADMIN_USER_IDS = 'u-1';
    const { getSessionPlan } = await import('../src/lib/auth');
    await expect(getSessionPlan()).resolves.toEqual({ userId: null, plan: 'free', isAdmin: false });
    expect(createServerClient).not.toHaveBeenCalled();
  });

  it('signed-in user: plan from profiles, admin from ADMIN_USER_IDS (comma separated, trimmed)', async () => {
    configure();
    process.env.ADMIN_USER_IDS = 'u-0, u-1 ,';
    currentUser = { id: 'u-1', email: 'owner@dexup.test' };
    const planFor = vi.fn().mockResolvedValue('pro');
    vi.doMock('../src/lib/db/client', () => ({ getDb: () => ({ db: true }) }));
    vi.doMock('../../engine/src/db/repo.ts', () => ({ planFor }));
    const { getSessionPlan } = await import('../src/lib/auth');
    await expect(getSessionPlan()).resolves.toEqual({ userId: 'u-1', plan: 'pro', isAdmin: true });
    expect(planFor).toHaveBeenCalledWith({ db: true }, 'u-1');
  });

  it('ADMIN_EMAILS no longer grants admin; an email never matches ADMIN_USER_IDS', async () => {
    configure();
    process.env.ADMIN_EMAILS = 'owner@dexup.test';
    process.env.ADMIN_USER_IDS = 'owner@dexup.test';
    currentUser = { id: 'u-3', email: 'owner@dexup.test' };
    vi.doMock('../src/lib/db/client', () => ({ getDb: () => null }));
    const { getSessionPlan } = await import('../src/lib/auth');
    await expect(getSessionPlan()).resolves.toMatchObject({ userId: 'u-3', isAdmin: false });
  });

  it('signed-in non-admin without a DB → free', async () => {
    configure();
    process.env.ADMIN_USER_IDS = 'u-1';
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
  const form = (priceKey: string, origin: string | null = 'http://localhost:3000') => {
    const body = new FormData();
    body.set('priceKey', priceKey);
    return new Request('http://localhost:3000/api/checkout', {
      method: 'POST', body, headers: origin ? { origin } : {},
    });
  };

  it('rejects a cross-site or Origin-less POST with 403', async () => {
    const checkoutUrl = vi.fn();
    vi.doMock('../src/lib/auth', () => ({ getSessionPlan: async () => ({ userId: 'u-1', plan: 'free', isAdmin: false }) }));
    vi.doMock('../src/lib/payments', async (orig) => ({
      ...(await orig<typeof import('../src/lib/payments')>()),
      getPaymentProvider: () => ({ checkoutUrl }),
    }));
    const { POST } = await import('../src/app/api/checkout/route');
    expect((await POST(form('pro_monthly', 'https://evil.test'))).status).toBe(403);
    expect((await POST(form('pro_monthly', null))).status).toBe(403);
    expect(checkoutUrl).not.toHaveBeenCalled();
  });

  it('a Pro user cannot start a second checkout → 409', async () => {
    const checkoutUrl = vi.fn();
    vi.doMock('../src/lib/auth', () => ({ getSessionPlan: async () => ({ userId: 'u-1', plan: 'pro', isAdmin: false }) }));
    vi.doMock('../src/lib/payments', async (orig) => ({
      ...(await orig<typeof import('../src/lib/payments')>()),
      getPaymentProvider: () => ({ checkoutUrl }),
    }));
    const { POST } = await import('../src/app/api/checkout/route');
    expect((await POST(form('pro_monthly'))).status).toBe(409);
    expect(checkoutUrl).not.toHaveBeenCalled();
  });

  it('signed out → login, then back to pricing', async () => {
    vi.doMock('../src/lib/auth', () => ({ getSessionPlan: async () => ({ userId: null, plan: 'free', isAdmin: false }) }));
    const { POST } = await import('../src/app/api/checkout/route');
    const res = await POST(form('pro_monthly'));
    expect(res.status).toBe(303);
    expect(new URL(res.headers.get('location')!).pathname).toBe('/login');
    // After signing in, the user lands straight in checkout for the plan they picked.
    expect(new URL(res.headers.get('location')!).searchParams.get('next')).toBe('/api/checkout?plan=pro_monthly');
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

describe('same-origin guard', () => {
  it('allows the request origin or the configured site origin, nothing else', async () => {
    const saved = process.env.NEXT_PUBLIC_SITE_URL;
    process.env.NEXT_PUBLIC_SITE_URL = 'https://dexup.app';
    const { sameOrigin } = await import('../src/lib/origin');
    const r = (origin?: string) => new Request('http://internal:3000/api/x', { method: 'POST', headers: origin ? { origin } : {} });
    expect(sameOrigin(r('http://internal:3000'))).toBe(true);
    expect(sameOrigin(r('https://dexup.app'))).toBe(true);
    expect(sameOrigin(r('https://dexup.app.evil.test'))).toBe(false);
    expect(sameOrigin(r('null'))).toBe(false);
    expect(sameOrigin(r())).toBe(false);
    if (saved === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
    else process.env.NEXT_PUBLIC_SITE_URL = saved;
  });

  it('portal and sign-out POSTs refuse cross-site requests', async () => {
    vi.doMock('../src/lib/auth', () => ({ getSessionPlan: async () => ({ userId: 'u-1', plan: 'pro', isAdmin: false }) }));
    const portal = await import('../src/app/api/portal/route');
    const signout = await import('../src/app/auth/signout/route');
    const evil = (p: string) => new Request(`http://localhost:3000${p}`, { method: 'POST', headers: { origin: 'https://evil.test' } });
    expect((await portal.POST(evil('/api/portal'))).status).toBe(403);
    expect((await signout.POST(evil('/auth/signout'))).status).toBe(403);
  });
});

describe('siteUrl', () => {
  it('treats a blank or invalid NEXT_PUBLIC_SITE_URL as unset', async () => {
    const saved = process.env.NEXT_PUBLIC_SITE_URL;
    const { siteUrl, siteHost } = await import('../src/lib/site');
    for (const v of ['', '   ', 'not a url']) {
      process.env.NEXT_PUBLIC_SITE_URL = v;
      expect(siteUrl()).toBe('http://localhost:3000');
      expect(siteHost()).toBe('dexup');
    }
    process.env.NEXT_PUBLIC_SITE_URL = 'https://dexup.app/';
    expect(siteUrl()).toBe('https://dexup.app');
    expect(siteHost()).toBe('dexup.app');
    if (saved === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
    else process.env.NEXT_PUBLIC_SITE_URL = saved;
  });

  it('in production an unset or invalid site URL is logged loudly (once), never silent', async () => {
    const env = process.env as Record<string, string | undefined>;
    const saved = { url: env.NEXT_PUBLIC_SITE_URL, node: env.NODE_ENV };
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.resetModules();
    const { siteUrl } = await import('../src/lib/site');
    try {
      env.NODE_ENV = 'development';
      delete env.NEXT_PUBLIC_SITE_URL;
      expect(siteUrl()).toBe('http://localhost:3000');
      expect(err).not.toHaveBeenCalled();
      env.NODE_ENV = 'production';
      env.NEXT_PUBLIC_SITE_URL = 'https://dexup.app';
      siteUrl();
      expect(err).not.toHaveBeenCalled();
      delete env.NEXT_PUBLIC_SITE_URL;
      expect(siteUrl()).toBe('http://localhost:3000');
      siteUrl();
      expect(err).toHaveBeenCalledTimes(1);
      expect(String(err.mock.calls[0]![0])).toMatch(/NEXT_PUBLIC_SITE_URL/);
    } finally {
      for (const [k, v] of [['NEXT_PUBLIC_SITE_URL', saved.url], ['NODE_ENV', saved.node]] as const) {
        if (v === undefined) delete env[k];
        else env[k] = v;
      }
      err.mockRestore();
    }
  });
});

describe('GET /api/checkout?plan= (the post-login hop straight into checkout)', () => {
  const get = (q: string) => new Request(`http://localhost:3000/api/checkout${q}`);
  const withSession = (session: { userId: string | null; plan: 'free' | 'pro'; isAdmin: boolean }, checkoutUrl = vi.fn().mockResolvedValue('https://checkout.stripe.test/s')) => {
    vi.doMock('../src/lib/auth', () => ({ getSessionPlan: async () => session }));
    vi.doMock('../src/lib/payments', async (orig) => ({
      ...(await orig<typeof import('../src/lib/payments')>()),
      getPaymentProvider: () => ({ checkoutUrl }),
    }));
    return checkoutUrl;
  };

  it('signed in, not subscribed → 303 to Stripe Checkout for that plan', async () => {
    const checkoutUrl = withSession({ userId: 'u-1', plan: 'free', isAdmin: false });
    const { GET } = await import('../src/app/api/checkout/route');
    const res = await GET(get('?plan=pro_yearly'));
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://checkout.stripe.test/s');
    expect(checkoutUrl).toHaveBeenCalledWith('u-1', 'pro_yearly');
  });

  it('founding is a valid plan key', async () => {
    const checkoutUrl = withSession({ userId: 'u-1', plan: 'free', isAdmin: false });
    const { GET } = await import('../src/app/api/checkout/route');
    expect((await GET(get('?plan=founding'))).status).toBe(303);
    expect(checkoutUrl).toHaveBeenCalledWith('u-1', 'founding');
  });

  it('signed out → login, coming back to the same checkout', async () => {
    withSession({ userId: null, plan: 'free', isAdmin: false });
    const { GET } = await import('../src/app/api/checkout/route');
    const loc = new URL((await GET(get('?plan=pro_monthly'))).headers.get('location')!);
    expect(loc.pathname).toBe('/login');
    expect(loc.searchParams.get('next')).toBe('/api/checkout?plan=pro_monthly');
  });

  it('already Pro → account (no second subscription); unknown plan → pricing', async () => {
    const checkoutUrl = withSession({ userId: 'u-1', plan: 'pro', isAdmin: false });
    const { GET } = await import('../src/app/api/checkout/route');
    expect(new URL((await GET(get('?plan=pro_monthly'))).headers.get('location')!).pathname).toBe('/account');
    expect(new URL((await GET(get('?plan=lifetime'))).headers.get('location')!).pathname).toBe('/pricing');
    expect(checkoutUrl).not.toHaveBeenCalled();
  });
});

describe('isPriceKey', () => {
  it('accepts the three plan keys only', async () => {
    const { isPriceKey, PRICE_KEYS } = await import('../src/lib/payments/provider');
    expect(PRICE_KEYS).toEqual(['pro_monthly', 'pro_yearly', 'founding']);
    expect(isPriceKey('founding')).toBe(true);
    expect(isPriceKey('free')).toBe(false);
  });
});
