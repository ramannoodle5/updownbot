import type { PaymentProvider } from './provider';
import { stripeProvider } from './stripe';

/** The active payment provider. Swap here to move off Stripe (spec §8). */
export function getPaymentProvider(): PaymentProvider {
  return stripeProvider;
}

export * from './provider';
