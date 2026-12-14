import { getSessionPlan } from '../../../lib/auth';
import { LOCAL_USER_ID } from '../../../lib/env';
import { forbiddenOrigin, sameOrigin } from '../../../lib/origin';
import { getPaymentProvider, isPriceKey, PaymentsNotConfiguredError, type PriceKey } from '../../../lib/payments';

function redirect(to: string | URL): Response {
  return new Response(null, { status: 303, headers: { location: String(to) } });
}

/** Where a signed-out visitor comes back to after login: straight into checkout for the same plan. */
function resumePath(priceKey: PriceKey): string {
  return `/api/checkout?plan=${priceKey}`;
}

type Outcome = { redirect: string | URL } | { json: unknown; status: number };

async function startCheckout(request: Request, priceKey: PriceKey, onPro: Outcome): Promise<Response> {
  const { userId, plan } = await getSessionPlan();
  if (!userId) {
    const login = new URL('/login', request.url);
    login.searchParams.set('next', resumePath(priceKey));
    return redirect(login);
  }
  if (userId === LOCAL_USER_ID) return Response.json({ error: 'local dev account' }, { status: 400 });
  if (plan === 'pro') return 'redirect' in onPro ? redirect(onPro.redirect) : Response.json(onPro.json, { status: onPro.status });
  try {
    return redirect(await getPaymentProvider().checkoutUrl(userId, priceKey));
  } catch (e) {
    if (e instanceof PaymentsNotConfiguredError) return redirect(new URL('/pricing?error=payments', request.url));
    console.error('checkout failed', e);
    return redirect(new URL('/pricing?error=checkout', request.url));
  }
}

/**
 * Form POST from /pricing → Stripe Checkout. Signed-out visitors log in first and come back
 * through GET below, so sign-up goes straight to checkout. Pro users manage billing in the portal.
 */
export async function POST(request: Request): Promise<Response> {
  if (!sameOrigin(request)) return forbiddenOrigin();
  const form = await request.formData().catch(() => null);
  const priceKey = form?.get('priceKey');
  if (!isPriceKey(priceKey)) return Response.json({ error: 'unknown plan' }, { status: 400 });
  return startCheckout(request, priceKey, { json: { error: 'already on Pro; manage it from your account' }, status: 409 });
}

/**
 * The post-login hop (`/login?next=/api/checkout?plan=…`). It only ever sends the user to their
 * own Stripe Checkout page (nothing is charged without them), so a plain link is safe.
 */
export async function GET(request: Request): Promise<Response> {
  const priceKey = new URL(request.url).searchParams.get('plan');
  if (!isPriceKey(priceKey)) return redirect(new URL('/pricing', request.url));
  return startCheckout(request, priceKey, { redirect: new URL('/account', request.url) });
}
