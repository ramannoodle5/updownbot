import { getDb } from '../../../../lib/db/client';
import { LOCAL_USER_ID } from '../../../../lib/env';
import { getPaymentProvider, InvalidSignatureError, PaymentsNotConfiguredError } from '../../../../lib/payments';
import { savePlan } from '../../../../lib/profiles';

/**
 * Stripe → plan changes (checkout.session.completed, customer.subscription.updated|deleted).
 * A downgrade is only saved after the provider has listed the customer's subscriptions and found
 * none that still gives Pro (lib/payments/stripe.ts); if that lookup fails this answers 500 and
 * Stripe retries, so a user is never downgraded on a guess.
 */
export async function POST(request: Request): Promise<Response> {
  const raw = await request.text();
  const signature = request.headers.get('stripe-signature') ?? '';
  let change;
  try {
    change = await getPaymentProvider().handleWebhook(raw, signature);
  } catch (e) {
    if (e instanceof InvalidSignatureError) return Response.json({ error: 'invalid signature' }, { status: 400 });
    if (e instanceof PaymentsNotConfiguredError) return Response.json({ error: e.message }, { status: 503 });
    console.error('stripe webhook failed', e);
    return Response.json({ error: 'webhook processing failed' }, { status: 500 });
  }
  if (change?.userId === LOCAL_USER_ID) return Response.json({ error: 'local dev account' }, { status: 400 });
  if (change) {
    const db = getDb();
    // 503 makes Stripe retry later instead of dropping the change.
    if (!db) return Response.json({ error: 'database not configured' }, { status: 503 });
    await savePlan(db, change);
  }
  return Response.json({ received: true });
}
