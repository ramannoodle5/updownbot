import Stripe from 'stripe';
import {
  InvalidSignatureError,
  NoBillingAccountError,
  PaymentsNotConfiguredError,
  type PaymentProvider,
  type PlanChange,
  type PriceKey,
} from './provider';
import { siteUrl } from '../site';

export interface StripeDeps {
  stripe: Stripe;
  webhookSecret: string;
  prices: Record<PriceKey, string | undefined>;
  siteUrl: string;
  /** Looks up the stored Stripe customer for a user (profiles.stripe_customer_id). */
  customerIdFor: (userId: string) => Promise<string | null>;
}

const PRICE_ENV: Record<PriceKey, string> = {
  pro_monthly: 'STRIPE_PRICE_PRO_MONTHLY',
  pro_yearly: 'STRIPE_PRICE_PRO_YEARLY',
  founding: 'STRIPE_PRICE_FOUNDING',
};

/** Statuses that keep Pro access (until the period end; planFor enforces the date). past_due loses access. */
const PRO_STATUSES = new Set<Stripe.Subscription.Status>(['active', 'trialing']);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function idOf(v: string | { id: string } | null | undefined): string | undefined {
  if (!v) return undefined;
  return typeof v === 'string' ? v : v.id;
}

function periodEnd(sub: Stripe.Subscription): Date | null {
  // Since API 2025-03-31 the period lives on the items; older payloads had it on the subscription.
  const legacy = (sub as unknown as { current_period_end?: number }).current_period_end;
  const sec = sub.items?.data?.[0]?.current_period_end ?? legacy;
  return typeof sec === 'number' ? new Date(sec * 1000) : null;
}

/** Maps a subscription as Stripe sees it NOW (always re-retrieved, never a webhook snapshot). */
function fromSubscription(sub: Stripe.Subscription, fallbackUserId?: string | null): PlanChange | null {
  const userId = sub.metadata?.userId || fallbackUserId || undefined;
  if (!userId) return null;
  if (!UUID.test(userId)) {
    console.warn('stripe webhook: ignoring subscription %s with malformed metadata.userId', sub.id);
    return null;
  }
  const customerId = idOf(sub.customer);
  const pro = PRO_STATUSES.has(sub.status);
  return {
    userId,
    plan: pro ? 'pro' : 'free',
    until: pro ? periodEnd(sub) : null,
    ...(customerId ? { customerId } : {}),
  };
}

/**
 * Before a downgrade: does this customer hold another subscription that still gives Pro (active or
 * trialing, for the same user)? Then the user keeps Pro until that one's period end. A failed list
 * throws, so the webhook answers 500 and Stripe retries, rather than wrongly downgrading.
 */
async function keepProFromOtherSubscription(stripe: Stripe, change: PlanChange, endedId: string): Promise<PlanChange> {
  if (change.plan === 'pro' || !change.customerId) return change;
  const list = await stripe.subscriptions.list({ customer: change.customerId, status: 'all', limit: 100 });
  const keep = list.data.find(
    (s) => s.id !== endedId && PRO_STATUSES.has(s.status) && (!s.metadata?.userId || s.metadata.userId === change.userId),
  );
  return keep ? { ...change, plan: 'pro', until: periodEnd(keep) } : change;
}

/** Re-reads a subscription and maps it to a plan change, keeping Pro if another subscription still gives it. */
async function planFromSubscription(stripe: Stripe, subId: string, fallbackUserId?: string | null): Promise<PlanChange | null> {
  const sub = await stripe.subscriptions.retrieve(subId);
  const change = fromSubscription(sub, fallbackUserId);
  return change ? keepProFromOtherSubscription(stripe, change, sub.id) : null;
}

/** Builds the Stripe provider. `deps` is resolved per call so env changes and test doubles apply. */
export function createStripeProvider(deps: () => StripeDeps): PaymentProvider {
  return {
    async checkoutUrl(userId, priceKey) {
      const d = deps();
      const price = d.prices[priceKey];
      if (!price) throw new PaymentsNotConfiguredError(PRICE_ENV[priceKey]);
      const customer = await d.customerIdFor(userId);
      const session = await d.stripe.checkout.sessions.create({
        mode: 'subscription',
        line_items: [{ price, quantity: 1 }],
        client_reference_id: userId,
        metadata: { userId },
        subscription_data: { metadata: { userId } },
        ...(customer ? { customer } : {}),
        allow_promotion_codes: true,
        success_url: `${d.siteUrl}/account?checkout=success`,
        cancel_url: `${d.siteUrl}/pricing`,
      });
      if (!session.url) throw new Error('Stripe returned a checkout session without a URL');
      return session.url;
    },

    async portalUrl(userId) {
      const d = deps();
      const customer = await d.customerIdFor(userId);
      if (!customer) throw new NoBillingAccountError();
      const session = await d.stripe.billingPortal.sessions.create({ customer, return_url: `${d.siteUrl}/account` });
      return session.url;
    },

    async handleWebhook(rawBody, signature) {
      const d = deps();
      let event: Stripe.Event;
      try {
        event = d.stripe.webhooks.constructEvent(rawBody, signature, d.webhookSecret);
      } catch (e) {
        throw new InvalidSignatureError((e as Error).message);
      }
      // Events can arrive late, twice or out of order: always re-read the subscription's current state.
      switch (event.type) {
        case 'checkout.session.completed': {
          const s = event.data.object;
          const subId = idOf(s.subscription);
          if (s.mode !== 'subscription' || !subId || s.payment_status === 'unpaid') return null;
          return planFromSubscription(d.stripe, subId, s.client_reference_id ?? s.metadata?.userId);
        }
        case 'customer.subscription.created':
        case 'customer.subscription.updated':
        case 'customer.subscription.deleted':
          return planFromSubscription(d.stripe, event.data.object.id);
        default:
          return null;
      }
    },
  };
}

let client: Stripe | undefined;

function envDeps(): StripeDeps {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new PaymentsNotConfiguredError('STRIPE_SECRET_KEY');
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret) throw new PaymentsNotConfiguredError('STRIPE_WEBHOOK_SECRET');
  client ??= new Stripe(key);
  return {
    stripe: client,
    webhookSecret,
    prices: {
      pro_monthly: process.env.STRIPE_PRICE_PRO_MONTHLY,
      pro_yearly: process.env.STRIPE_PRICE_PRO_YEARLY,
      founding: process.env.STRIPE_PRICE_FOUNDING,
    },
    siteUrl: siteUrl(),
    customerIdFor: async (userId) => {
      const [{ getDb }, { getProfile }] = await Promise.all([import('../db/client'), import('../profiles')]);
      const db = getDb();
      return db ? ((await getProfile(db, userId))?.stripeCustomerId ?? null) : null;
    },
  };
}

/** The production provider, configured from env (STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PRICE_*). */
export const stripeProvider: PaymentProvider = createStripeProvider(envDeps);
