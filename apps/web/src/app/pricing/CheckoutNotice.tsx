'use client';

import { useSearchParams } from 'next/navigation';

const MESSAGES: Record<string, string> = {
  payments: 'Payments are not set up yet on this server (Stripe keys are missing).',
  checkout: 'We could not start checkout. Please try again in a moment.',
};

export function CheckoutNotice() {
  const error = useSearchParams().get('error');
  const msg = error ? MESSAGES[error] : undefined;
  if (!msg) return null;
  return (
    <p role="alert" className="mt-8 rounded-xl border border-down/40 bg-down/10 px-4 py-3 text-sm text-text">
      {msg}
    </p>
  );
}
