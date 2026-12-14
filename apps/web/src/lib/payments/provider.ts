/**
 * Billing sits behind this interface so Stripe can be swapped for another provider
 * (crypto checkout, Whop, …) without touching the rest of the site (spec §8).
 */
/** `founding` is optional (STRIPE_PRICE_FOUNDING): a lifetime-locked Pro price for the first members. */
export type PriceKey = 'pro_monthly' | 'pro_yearly' | 'founding';
export type Plan = 'free' | 'pro';

export interface PlanChange {
  userId: string;
  plan: Plan;
  until: Date | null;
  /** Provider customer id, stored so the billing portal can be opened later. */
  customerId?: string;
}

export interface PaymentProvider {
  checkoutUrl(userId: string, priceKey: PriceKey): Promise<string>;
  portalUrl(userId: string): Promise<string>;
  /** Verifies the signature and maps the event to a plan change (null = nothing to do). */
  handleWebhook(rawBody: string, signature: string): Promise<PlanChange | null>;
}

export const PRICE_KEYS: readonly PriceKey[] = ['pro_monthly', 'pro_yearly', 'founding'];

export function isPriceKey(v: unknown): v is PriceKey {
  return typeof v === 'string' && (PRICE_KEYS as readonly string[]).includes(v);
}

/** The webhook signature did not verify; answer 400. */
export class InvalidSignatureError extends Error {
  constructor(message = 'Invalid webhook signature') {
    super(message);
    this.name = 'InvalidSignatureError';
  }
}

/** A required env var is missing; answer 503 and show a setup notice. */
export class PaymentsNotConfiguredError extends Error {
  constructor(missing: string) {
    super(`Payments are not configured: set ${missing}`);
    this.name = 'PaymentsNotConfiguredError';
  }
}

/** The user has never checked out, so there is no billing account to manage. */
export class NoBillingAccountError extends Error {
  constructor() {
    super('No billing account yet for this user');
    this.name = 'NoBillingAccountError';
  }
}
