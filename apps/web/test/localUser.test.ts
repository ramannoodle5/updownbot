import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ENV = ['LOCAL_USER', 'NODE_ENV', 'NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'ADMIN_USER_IDS'] as const;
const saved: Record<string, string | undefined> = {};
const LOCAL_ID = '00000000-0000-0000-0000-000000000001';
const env = process.env as Record<string, string | undefined>;

beforeEach(() => {
  for (const k of ENV) saved[k] = env[k];
  for (const k of ['LOCAL_USER', 'NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'ADMIN_USER_IDS']) delete env[k];
  env.NODE_ENV = 'development';
  vi.resetModules();
  vi.doMock('next/headers', () => ({ cookies: async () => ({ getAll: () => [], set: () => {} }) }));
});

afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete env[k];
    else env[k] = saved[k];
  }
  vi.doUnmock('next/headers');
  vi.doUnmock('../src/lib/auth');
  vi.doUnmock('../src/lib/payments');
  vi.restoreAllMocks();
});

describe('local dev session (LOCAL_USER=pro)', () => {
  it('returns the fixed local Pro admin only with LOCAL_USER=pro, non-production, no Supabase', async () => {
    env.LOCAL_USER = 'pro';
    const { getViewer, getSessionPlan } = await import('../src/lib/auth');
    await expect(getViewer()).resolves.toEqual({
      configured: true, userId: LOCAL_ID, email: 'owner@localhost', plan: 'pro', isAdmin: true, local: true,
    });
    await expect(getSessionPlan()).resolves.toEqual({ userId: LOCAL_ID, plan: 'pro', isAdmin: true });
  });

  it('is off without LOCAL_USER, or with another value', async () => {
    const { getViewer } = await import('../src/lib/auth');
    expect((await getViewer()).userId).toBeNull();
    env.LOCAL_USER = 'free';
    expect((await getViewer()).userId).toBeNull();
  });

  it('is ignored in production, with a loud warning', async () => {
    env.LOCAL_USER = 'pro';
    env.NODE_ENV = 'production';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { getViewer } = await import('../src/lib/auth');
    const v = await getViewer();
    expect(v.userId).toBeNull();
    expect(v.plan).toBe('free');
    expect(v.isAdmin).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('LOCAL_USER'));
  });

  it('is ignored when Supabase is configured', async () => {
    env.LOCAL_USER = 'pro';
    env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.test';
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon';
    const { localUserEnabled } = await import('../src/lib/env');
    expect(localUserEnabled()).toBe(false);
  });

  const post = (path: string) => new Request(`http://localhost:3000${path}`, { method: 'POST', headers: { origin: 'http://localhost:3000' }, body: new URLSearchParams({ priceKey: 'pro_monthly' }) });

  it('checkout and portal refuse the local user with 400 and never call the provider', async () => {
    const checkoutUrl = vi.fn();
    const portalUrl = vi.fn();
    vi.doMock('../src/lib/auth', () => ({ getSessionPlan: async () => ({ userId: LOCAL_ID, plan: 'pro', isAdmin: true }) }));
    vi.doMock('../src/lib/payments', async (orig) => ({
      ...(await orig<typeof import('../src/lib/payments')>()),
      getPaymentProvider: () => ({ checkoutUrl, portalUrl }),
    }));
    const checkout = await import('../src/app/api/checkout/route');
    const portal = await import('../src/app/api/portal/route');
    const c = await checkout.POST(post('/api/checkout'));
    expect(c.status).toBe(400);
    expect(await c.json()).toEqual({ error: 'local dev account' });
    const p = await portal.POST(post('/api/portal'));
    expect(p.status).toBe(400);
    expect(checkoutUrl).not.toHaveBeenCalled();
    expect(portalUrl).not.toHaveBeenCalled();
  });

  it('the Stripe webhook refuses a plan change for the local user', async () => {
    const savePlan = vi.fn();
    vi.doMock('../src/lib/payments', async (orig) => ({
      ...(await orig<typeof import('../src/lib/payments')>()),
      getPaymentProvider: () => ({ handleWebhook: async () => ({ userId: LOCAL_ID, plan: 'pro', until: null }) }),
    }));
    vi.doMock('../src/lib/profiles', () => ({ savePlan }));
    const { POST } = await import('../src/app/api/stripe/webhook/route');
    const res = await POST(new Request('http://localhost:3000/api/stripe/webhook', { method: 'POST', body: '{}' }));
    expect(res.status).toBe(400);
    expect(savePlan).not.toHaveBeenCalled();
    vi.doUnmock('../src/lib/profiles');
  });
});
