import { getSessionPlan } from '../../../lib/auth';
import { LOCAL_USER_ID } from '../../../lib/env';
import { forbiddenOrigin, sameOrigin } from '../../../lib/origin';
import { getPaymentProvider, isPriceKey, PaymentsNotConfiguredError } from '../../../lib/payments';

function redirect(to: string | URL): Response {
  return new Response(null, { status: 303, headers: { location: String(to) } });
}

/** Form POST from /pricing → Stripe Checkout. Requires login; Pro users manage billing in the portal instead. */
export async function POST(request: Request): Promise<Response> {
  if (!sameOrigin(request)) return forbiddenOrigin();
  const form = await request.formData().catch(() => null);
  const priceKey = form?.get('priceKey');
  if (!isPriceKey(priceKey)) return Response.json({ error: 'unknown plan' }, { status: 400 });

  const { userId, plan } = await getSessionPlan();
  if (!userId) {
    const login = new URL('/login', request.url);
    login.searchParams.set('next', '/pricing');
    return redirect(login);
  }
  if (userId === LOCAL_USER_ID) return Response.json({ error: 'local dev account' }, { status: 400 });
  if (plan === 'pro') return Response.json({ error: 'already on Pro; manage it from your account' }, { status: 409 });
  try {
    return redirect(await getPaymentProvider().checkoutUrl(userId, priceKey));
  } catch (e) {
    if (e instanceof PaymentsNotConfiguredError) return redirect(new URL('/pricing?error=payments', request.url));
    console.error('checkout failed', e);
    return redirect(new URL('/pricing?error=checkout', request.url));
  }
}
