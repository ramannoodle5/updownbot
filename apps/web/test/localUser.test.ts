import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionPlan } from '../src/lib/auth';
import type { PaymentProvider } from '../src/lib/payments';

/**
 * Every module is imported once, statically, when the file loads, and the doubles are switched per
 * test. No vi.resetModules or dynamic imports inside tests: those re-evaluated the auth, Stripe and
 * database modules in every test, which made this file slow and timing-dependent under a full run.
 * Everything under test reads process.env at call time, so changing env per test is enough.
 */
const doubles = vi.hoisted(() => ({
  session: null as SessionPlan | null,
  provider: null as Partial<PaymentProvider> | null,
  savePlan: null as ((...a: unknown[]) => Promise<void>) | null,
}));

vi.mock('next/headers', () => ({ cookies: async () => ({ getAll: () => [], set: () => {} }) }));
vi.mock('../src/lib/auth', async (orig) => {
  const real = await orig<typeof import('../src/lib/auth')>();
  return { ...real, getSessionPlan: () => (doubles.session ? Promise.resolve(doubles.session) : real.getSessionPlan()) };
});
vi.mock('../src/lib/payments', async (orig) => {
  const real = await orig<typeof import('../src/lib/payments')>();
  return { ...real, getPaymentProvider: () => (doubles.provider as PaymentProvider | null) ?? real.getPaymentProvider() };
});
vi.mock('../src/lib/profiles', async (orig) => {
  const real = await orig<typeof import('../src/lib/profiles')>();
  return { ...real, savePlan: (...a: Parameters<typeof real.savePlan>) => (doubles.savePlan ? doubles.savePlan(...a) : real.savePlan(...a)) };
});

import { getSessionPlan, getViewer } from '../src/lib/auth';
import { localUserEnabled } from '../src/lib/env';
import * as checkout from '../src/app/api/checkout/route';
import * as portal from '../src/app/api/portal/route';
import * as webhook from '../src/app/api/stripe/webhook/route';

const ENV = ['LOCAL_USER', 'NODE_ENV', 'NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'ADMIN_USER_IDS'] as const;
const saved: Record<string, string | undefined> = {};
const LOCAL_ID = '00000000-0000-0000-0000-000000000001';
const env = process.env as Record<string, string | undefined>;

beforeEach(() => {
  for (const k of ENV) saved[k] = env[k];
  for (const k of ['LOCAL_USER', 'NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'ADMIN_USER_IDS']) delete env[k];
  env.NODE_ENV = 'development';
  doubles.session = null;
  doubles.provider = null;
  doubles.savePlan = null;
});

afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete env[k];
    else env[k] = saved[k];
  }
  vi.restoreAllMocks();
});

describe('local dev session (LOCAL_USER=pro)', () => {
  it('returns the fixed local Pro admin only with LOCAL_USER=pro, non-production, no Supabase', async () => {
    env.LOCAL_USER = 'pro';
    await expect(getViewer()).resolves.toEqual({
      configured: true, userId: LOCAL_ID, email: 'owner@localhost', plan: 'pro', isAdmin: true, local: true,
    });
    await expect(getSessionPlan()).resolves.toEqual({ userId: LOCAL_ID, plan: 'pro', isAdmin: true });
  });

  it('is off without LOCAL_USER, or with another value', async () => {
    expect((await getViewer()).userId).toBeNull();
    env.LOCAL_USER = 'free';
    expect((await getViewer()).userId).toBeNull();
  });

  it('is ignored in production, with a loud warning', async () => {
    env.LOCAL_USER = 'pro';
    env.NODE_ENV = 'production';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const v = await getViewer();
    expect(v.userId).toBeNull();
    expect(v.plan).toBe('free');
    expect(v.isAdmin).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('LOCAL_USER'));
  });

  it('is ignored when Supabase is configured', () => {
    env.LOCAL_USER = 'pro';
    env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.test';
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon';
    expect(localUserEnabled()).toBe(false);
  });

  const post = (path: string) => new Request(`http://localhost:3000${path}`, { method: 'POST', headers: { origin: 'http://localhost:3000' }, body: new URLSearchParams({ priceKey: 'pro_monthly' }) });

  it('checkout and portal refuse the local user with 400 and never call the provider', async () => {
    const checkoutUrl = vi.fn();
    const portalUrl = vi.fn();
    doubles.session = { userId: LOCAL_ID, plan: 'pro', isAdmin: true };
    doubles.provider = { checkoutUrl, portalUrl };
    const c = await checkout.POST(post('/api/checkout'));
    expect(c.status).toBe(400);
    expect(await c.json()).toEqual({ error: 'local dev account' });
    const p = await portal.POST(post('/api/portal'));
    expect(p.status).toBe(400);
    expect(checkoutUrl).not.toHaveBeenCalled();
    expect(portalUrl).not.toHaveBeenCalled();
  });

  it('the Stripe webhook refuses a plan change for the local user', async () => {
    const savePlan = vi.fn(async () => {});
    doubles.provider = { handleWebhook: async () => ({ userId: LOCAL_ID, plan: 'pro', until: null }) };
    doubles.savePlan = savePlan;
    const res = await webhook.POST(new Request('http://localhost:3000/api/stripe/webhook', { method: 'POST', body: '{}' }));
    expect(res.status).toBe(400);
    expect(savePlan).not.toHaveBeenCalled();
  });
});
