import Stripe from 'stripe';
import {
  InvalidSignatureError,
  NoBillingAccountError,
  PaymentsNotConfiguredError,
  type PaymentProvider,
  type PlanChange,
  type PriceKey,
} from './provider';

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
};

/** Statuses that keep Pro access (until the period end; planFor enforces the date). */
const PRO_STATUSES = new Set<Stripe.Subscription.Status>(['active', 'trialing', 'past_due']);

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

function fromSubscription(sub: Stripe.Subscription, deleted: boolean): PlanChange | null {
  const userId = sub.metadata?.userId;
  if (!userId) return null;
  const customerId = idOf(sub.customer);
  const pro = !deleted && PRO_STATUSES.has(sub.status);
  return {
    userId,
    plan: pro ? 'pro' : 'free',
    until: pro ? periodEnd(sub) : null,
    ...(customerId ? { customerId } : {}),
  };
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
      switch (event.type) {
        case 'checkout.session.completed': {
          const s = event.data.object;
          const userId = s.client_reference_id ?? s.metadata?.userId;
          const subId = idOf(s.subscription);
          if (s.mode !== 'subscription' || !userId || !subId) return null;
          const sub = await d.stripe.subscriptions.retrieve(subId);
          const customerId = idOf(s.customer) ?? idOf(sub.customer);
          return { userId, plan: 'pro', until: periodEnd(sub), ...(customerId ? { customerId } : {}) };
        }
        case 'customer.subscription.updated':
          return fromSubscription(event.data.object, false);
        case 'customer.subscription.deleted':
          return fromSubscription(event.data.object, true);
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
    prices: { pro_monthly: process.env.STRIPE_PRICE_PRO_MONTHLY, pro_yearly: process.env.STRIPE_PRICE_PRO_YEARLY },
    siteUrl: (process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3000').replace(/\/$/, ''),
    customerIdFor: async (userId) => {
      const [{ getDb }, { getProfile }] = await Promise.all([import('../db/client'), import('../profiles')]);
      const db = getDb();
      return db ? ((await getProfile(db, userId))?.stripeCustomerId ?? null) : null;
    },
  };
}

/** The production provider, configured from env (STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PRICE_*). */
export const stripeProvider: PaymentProvider = createStripeProvider(envDeps);
