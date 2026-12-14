import Stripe from 'stripe';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStripeProvider, type StripeDeps } from '../src/lib/payments/stripe';
import { InvalidSignatureError } from '../src/lib/payments/provider';

const SECRET = 'whsec_test_secret';
const stripe = new Stripe('sk_test_dummy');

function signed(event: object, secret = SECRET) {
  const payload = JSON.stringify(event);
  return { payload, signature: stripe.webhooks.generateTestHeaderString({ payload, secret }) };
}

function evt(type: string, object: object) {
  return { id: 'evt_1', object: 'event', type, data: { object }, created: 1_800_000_000, livemode: false };
}

const PERIOD_END = 1_802_592_000; // 2027-02-14T00:00:00Z
const U1 = '00000000-0000-4000-8000-0000000000a1';
const U5 = '00000000-0000-4000-8000-0000000000a5';
const U9 = '00000000-0000-4000-8000-0000000000a9';

function subscription(status: string, userId = U1) {
  return {
    id: 'sub_1',
    object: 'subscription',
    status,
    customer: 'cus_1',
    metadata: { userId },
    items: { object: 'list', data: [{ id: 'si_1', current_period_end: PERIOD_END }] },
  };
}

/** Stripe's current view of sub_1 (what a re-retrieve returns); the customer has no other subscriptions. */
function currentSub(status: string, userId = U1) {
  customerSubs([]);
  return vi.spyOn(stripe.subscriptions, 'retrieve').mockResolvedValue(subscription(status, userId) as never);
}

/** What listing the customer's subscriptions returns (checked before any downgrade). */
function customerSubs(subs: object[]) {
  return vi.spyOn(stripe.subscriptions, 'list').mockResolvedValue({ object: 'list', data: subs, has_more: false } as never);
}

const PERIOD_END_2 = 1_805_270_400; // 2027-03-17T00:00:00Z
function otherSub(status: string, userId = U1) {
  return { ...subscription(status, userId), id: 'sub_2', items: { object: 'list', data: [{ id: 'si_2', current_period_end: PERIOD_END_2 }] } };
}

function provider(overrides: Partial<StripeDeps> = {}) {
  return createStripeProvider(() => ({
    stripe,
    webhookSecret: SECRET,
    prices: { pro_monthly: 'price_month', pro_yearly: 'price_year', founding: undefined },
    siteUrl: 'https://dexup.test',
    customerIdFor: async () => null,
    ...overrides,
  }));
}

afterEach(() => vi.restoreAllMocks());

describe('stripe provider webhooks', () => {
  it('subscription.deleted webhook → plan free', async () => {
    const retrieve = currentSub('canceled');
    const { payload, signature } = signed(evt('customer.subscription.deleted', subscription('canceled')));
    await expect(provider().handleWebhook(payload, signature)).resolves.toEqual({
      userId: U1, plan: 'free', until: null, customerId: 'cus_1',
    });
    expect(retrieve).toHaveBeenCalledWith('sub_1');
  });

  it('checkout.session.completed → plan pro with until', async () => {
    const retrieve = currentSub('active', U9);
    const session = {
      id: 'cs_1', object: 'checkout.session', mode: 'subscription', client_reference_id: U9, payment_status: 'paid',
      customer: 'cus_9', subscription: 'sub_1', metadata: { userId: U9 },
    };
    const { payload, signature } = signed(evt('checkout.session.completed', session));
    const r = await provider().handleWebhook(payload, signature);
    expect(retrieve).toHaveBeenCalledWith('sub_1');
    expect(r).toEqual({ userId: U9, plan: 'pro', until: new Date(PERIOD_END * 1000), customerId: 'cus_1' });
  });

  it('checkout.session.completed with payment_status unpaid never grants pro', async () => {
    const retrieve = currentSub('active', U9);
    const session = {
      id: 'cs_2', object: 'checkout.session', mode: 'subscription', client_reference_id: U9, payment_status: 'unpaid',
      customer: 'cus_9', subscription: 'sub_1', metadata: { userId: U9 },
    };
    const { payload, signature } = signed(evt('checkout.session.completed', session));
    expect(await provider().handleWebhook(payload, signature)).toBeNull();
    expect(retrieve).not.toHaveBeenCalled();
  });

  it('checkout.session.completed maps the subscription CURRENT status (incomplete → free)', async () => {
    currentSub('incomplete', U9);
    const session = {
      id: 'cs_3', object: 'checkout.session', mode: 'subscription', client_reference_id: U9, payment_status: 'paid',
      customer: 'cus_9', subscription: 'sub_1', metadata: { userId: U9 },
    };
    const { payload, signature } = signed(evt('checkout.session.completed', session));
    expect(await provider().handleWebhook(payload, signature)).toMatchObject({ userId: U9, plan: 'free', until: null });
  });

  it('subscription.updated: active → pro until period end; unpaid → free', async () => {
    const a = signed(evt('customer.subscription.updated', subscription('active')));
    currentSub('active');
    expect(await provider().handleWebhook(a.payload, a.signature)).toMatchObject({
      plan: 'pro', until: new Date(PERIOD_END * 1000),
    });
    vi.restoreAllMocks();
    currentSub('unpaid');
    const b = signed(evt('customer.subscription.updated', subscription('unpaid')));
    expect(await provider().handleWebhook(b.payload, b.signature)).toMatchObject({ plan: 'free', until: null });
  });

  it('past_due → free (only active and trialing keep Pro)', async () => {
    currentSub('past_due');
    const a = signed(evt('customer.subscription.updated', subscription('past_due')));
    expect(await provider().handleWebhook(a.payload, a.signature)).toMatchObject({ plan: 'free', until: null });
    vi.restoreAllMocks();
    currentSub('trialing');
    const b = signed(evt('customer.subscription.updated', subscription('trialing')));
    expect(await provider().handleWebhook(b.payload, b.signature)).toMatchObject({ plan: 'pro' });
  });

  it('out-of-order redelivery: deleted, then a stale updated(active) → stays free', async () => {
    currentSub('canceled');
    const del = signed(evt('customer.subscription.deleted', subscription('canceled')));
    expect(await provider().handleWebhook(del.payload, del.signature)).toMatchObject({ plan: 'free' });
    const stale = signed(evt('customer.subscription.updated', subscription('active')));
    expect(await provider().handleWebhook(stale.payload, stale.signature)).toMatchObject({ plan: 'free', until: null });
  });

  it('a downgrade first lists the customer: another active or trialing subscription keeps Pro', async () => {
    currentSub('canceled');
    const list = customerSubs([subscription('canceled'), otherSub('active')]);
    const del = signed(evt('customer.subscription.deleted', subscription('canceled')));
    expect(await provider().handleWebhook(del.payload, del.signature)).toEqual({
      userId: U1, plan: 'pro', until: new Date(PERIOD_END_2 * 1000), customerId: 'cus_1',
    });
    expect(list).toHaveBeenCalledWith({ customer: 'cus_1', status: 'all', limit: 100 });
    customerSubs([otherSub('trialing')]);
    expect(await provider().handleWebhook(del.payload, del.signature)).toMatchObject({ plan: 'pro' });
  });

  it('a downgrade stands when the other subscriptions are not active, or belong to another user', async () => {
    currentSub('canceled');
    customerSubs([otherSub('past_due'), otherSub('canceled'), otherSub('active', U9)]);
    const del = signed(evt('customer.subscription.deleted', subscription('canceled')));
    expect(await provider().handleWebhook(del.payload, del.signature)).toMatchObject({ plan: 'free', until: null });
  });

  it('an upgrade never needs the list; a failed list throws (Stripe retries) instead of downgrading', async () => {
    currentSub('active');
    const list = customerSubs([]);
    const up = signed(evt('customer.subscription.updated', subscription('active')));
    expect(await provider().handleWebhook(up.payload, up.signature)).toMatchObject({ plan: 'pro' });
    expect(list).not.toHaveBeenCalled();
    currentSub('canceled');
    vi.spyOn(stripe.subscriptions, 'list').mockRejectedValue(new Error('stripe down'));
    const del = signed(evt('customer.subscription.deleted', subscription('canceled')));
    await expect(provider().handleWebhook(del.payload, del.signature)).rejects.toThrow('stripe down');
  });

  it('ignores events it does not handle and subscriptions without a user', async () => {
    const a = signed(evt('invoice.paid', { id: 'in_1', object: 'invoice' }));
    expect(await provider().handleWebhook(a.payload, a.signature)).toBeNull();
    vi.spyOn(stripe.subscriptions, 'retrieve').mockResolvedValue({ ...subscription('canceled'), metadata: {} } as never);
    const b = signed(evt('customer.subscription.deleted', { ...subscription('canceled'), metadata: {} }));
    expect(await provider().handleWebhook(b.payload, b.signature)).toBeNull();
  });

  it('a malformed metadata.userId is ignored (null), never saved', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    currentSub('active', 'not-a-uuid');
    const a = signed(evt('customer.subscription.updated', subscription('active', 'not-a-uuid')));
    expect(await provider().handleWebhook(a.payload, a.signature)).toBeNull();
    expect(warn).toHaveBeenCalled();
  });

  it('rejects a bad signature with InvalidSignatureError', async () => {
    const { payload } = signed(evt('customer.subscription.deleted', subscription('canceled')));
    const forged = signed(evt('customer.subscription.deleted', subscription('canceled')), 'whsec_other').signature;
    await expect(provider().handleWebhook(payload, forged)).rejects.toBeInstanceOf(InvalidSignatureError);
    await expect(provider().handleWebhook(payload, '')).rejects.toBeInstanceOf(InvalidSignatureError);
  });
});

describe('stripe provider checkout and portal', () => {
  it('checkoutUrl uses the env price id and tags the user', async () => {
    const create = vi.spyOn(stripe.checkout.sessions, 'create')
      .mockResolvedValue({ url: 'https://checkout.stripe.test/s' } as never);
    const url = await provider({ customerIdFor: async () => 'cus_7' }).checkoutUrl('u-7', 'pro_yearly');
    expect(url).toBe('https://checkout.stripe.test/s');
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'subscription',
      line_items: [{ price: 'price_year', quantity: 1 }],
      client_reference_id: 'u-7',
      customer: 'cus_7',
      subscription_data: { metadata: { userId: 'u-7' } },
      success_url: 'https://dexup.test/account?checkout=success',
      cancel_url: 'https://dexup.test/pricing',
    }));
  });

  it('checkoutUrl fails clearly when the price is not configured', async () => {
    const p = provider({ prices: { pro_monthly: undefined, pro_yearly: undefined, founding: undefined } });
    await expect(p.checkoutUrl('u-1', 'pro_monthly')).rejects.toThrow(/STRIPE_PRICE_PRO_MONTHLY/);
  });

  it('portalUrl opens the billing portal for the stored customer', async () => {
    const create = vi.spyOn(stripe.billingPortal.sessions, 'create')
      .mockResolvedValue({ url: 'https://billing.stripe.test/p' } as never);
    const url = await provider({ customerIdFor: async () => 'cus_3' }).portalUrl('u-3');
    expect(url).toBe('https://billing.stripe.test/p');
    expect(create).toHaveBeenCalledWith({ customer: 'cus_3', return_url: 'https://dexup.test/account' });
    await expect(provider().portalUrl('u-4')).rejects.toThrow(/no billing account/i);
  });
});

describe('POST /api/stripe/webhook', () => {
  const ENV = ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'DATABASE_URL'] as const;
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of ENV) saved[k] = process.env[k];
    process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
    process.env.STRIPE_WEBHOOK_SECRET = SECRET;
    vi.resetModules();
  });
  afterEach(() => {
    for (const k of ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    vi.doUnmock('../src/lib/profiles');
    vi.doUnmock('../src/lib/db/client');
    vi.doUnmock('stripe');
  });

  function request(payload: string, signature: string) {
    return new Request('http://localhost/api/stripe/webhook', {
      method: 'POST', body: payload, headers: { 'stripe-signature': signature },
    });
  }

  it('bad signature → 400', async () => {
    const savePlan = vi.fn();
    vi.doMock('../src/lib/profiles', () => ({ savePlan }));
    vi.doMock('../src/lib/db/client', () => ({ getDb: () => ({}) }));
    const { POST } = await import('../src/app/api/stripe/webhook/route');
    const { payload } = signed(evt('customer.subscription.deleted', subscription('canceled')));
    const res = await POST(request(payload, 't=1,v1=deadbeef'));
    expect(res.status).toBe(400);
    expect(savePlan).not.toHaveBeenCalled();
  });

  /** The route builds its own Stripe client from env; give it a stubbed subscription lookup. */
  function stubRetrieve(status: string, userId: string) {
    vi.doMock('stripe', async (orig) => {
      const Real = (await orig<typeof import('stripe')>()).default;
      class FakeStripe extends Real {
        constructor(key: string) {
          super(key);
          (this as unknown as { subscriptions: unknown }).subscriptions = {
            retrieve: async () => subscription(status, userId),
            list: async () => ({ object: 'list', data: [], has_more: false }),
          };
        }
      }
      return { default: FakeStripe };
    });
  }

  it('valid event → saves the plan change and returns 200', async () => {
    const savePlan = vi.fn().mockResolvedValue(undefined);
    const db = { fake: true };
    vi.doMock('../src/lib/profiles', () => ({ savePlan }));
    vi.doMock('../src/lib/db/client', () => ({ getDb: () => db }));
    stubRetrieve('canceled', U5);
    const { POST } = await import('../src/app/api/stripe/webhook/route');
    const { payload, signature } = signed(evt('customer.subscription.deleted', subscription('canceled', U5)));
    const res = await POST(request(payload, signature));
    expect(res.status).toBe(200);
    expect(savePlan).toHaveBeenCalledWith(db, { userId: U5, plan: 'free', until: null, customerId: 'cus_1' });
  });

  it('malformed metadata.userId → logged and acknowledged with 200, nothing saved', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const savePlan = vi.fn();
    vi.doMock('../src/lib/profiles', () => ({ savePlan }));
    vi.doMock('../src/lib/db/client', () => ({ getDb: () => ({}) }));
    stubRetrieve('active', 'oops');
    const { POST } = await import('../src/app/api/stripe/webhook/route');
    const { payload, signature } = signed(evt('customer.subscription.updated', subscription('active', 'oops')));
    const res = await POST(request(payload, signature));
    expect(res.status).toBe(200);
    expect(savePlan).not.toHaveBeenCalled();
  });

  it('payments not configured → 503', async () => {
    delete process.env.STRIPE_WEBHOOK_SECRET;
    vi.doMock('../src/lib/profiles', () => ({ savePlan: vi.fn() }));
    vi.doMock('../src/lib/db/client', () => ({ getDb: () => ({}) }));
    const { POST } = await import('../src/app/api/stripe/webhook/route');
    const res = await POST(request('{}', 'x'));
    expect(res.status).toBe(503);
  });
});

describe.skipIf(!process.env.DATABASE_URL)('profiles (db)', () => {
  let ctx: Awaited<ReturnType<typeof import('./helpers/tempDb').createTempDb>>;
  beforeAll(async () => {
    const { createTempDb } = await import('./helpers/tempDb');
    ctx = await createTempDb(process.env.DATABASE_URL!);
  });
  afterAll(() => ctx?.close());

  it('savePlan upserts plan, until and customer; planFor reads it back', async () => {
    const { savePlan, getProfile } = await import('../src/lib/profiles');
    const { planFor } = await import('../../engine/src/db/repo.ts');
    const userId = '00000000-0000-4000-8000-000000000001';
    const until = new Date('2030-01-01T00:00:00Z');
    await savePlan(ctx.db, { userId, plan: 'pro', until, customerId: 'cus_1' });
    expect(await planFor(ctx.db, userId)).toBe('pro');
    await savePlan(ctx.db, { userId, plan: 'free', until: null });
    expect(await planFor(ctx.db, userId)).toBe('free');
    const p = await getProfile(ctx.db, userId);
    expect(p).toMatchObject({ plan: 'free', planUntil: null, stripeCustomerId: 'cus_1' });
  });
});
