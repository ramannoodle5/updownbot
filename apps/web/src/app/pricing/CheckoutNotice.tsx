'use client';

import { useSearchParams } from 'next/navigation';

const MESSAGES: Record<string, string> = {
  payments: 'Payments are not set up yet on this server (Stripe keys are missing).',
  checkout: 'We could not start checkout. Please try again in a moment.',
};

/** Why /app sent the visitor here (`?need=sub` or `?need=renew`). */
const NEED: Record<string, string> = {
  sub: 'Subscribe to see live calls.',
  renew: 'Your subscription has ended. Renew to see live calls again.',
};

export function CheckoutNotice() {
  const params = useSearchParams();
  const need = params.get('need');
  const needMsg = need ? NEED[need] : undefined;
  if (needMsg) {
    return (
      <p role="status" className="mt-8 rounded-xl border border-accent/40 bg-accent/10 px-4 py-3 text-sm font-medium text-text">
        {needMsg}
      </p>
    );
  }
  const error = params.get('error');
  const msg = error ? MESSAGES[error] : undefined;
  if (!msg) return null;
  return (
    <p role="alert" className="mt-8 rounded-xl border border-down/40 bg-down/10 px-4 py-3 text-sm text-text">
      {msg}
    </p>
  );
}
