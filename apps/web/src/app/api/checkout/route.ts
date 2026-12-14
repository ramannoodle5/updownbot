import { getSessionPlan } from '../../../lib/auth';
import { getPaymentProvider, isPriceKey, PaymentsNotConfiguredError } from '../../../lib/payments';

function redirect(to: string | URL): Response {
  return new Response(null, { status: 303, headers: { location: String(to) } });
}

/** Form POST from /pricing → Stripe Checkout. Requires login. */
export async function POST(request: Request): Promise<Response> {
  const form = await request.formData().catch(() => null);
  const priceKey = form?.get('priceKey');
  if (!isPriceKey(priceKey)) return Response.json({ error: 'unknown plan' }, { status: 400 });

  const { userId } = await getSessionPlan();
  if (!userId) {
    const login = new URL('/login', request.url);
    login.searchParams.set('next', '/pricing');
    return redirect(login);
  }
  try {
    return redirect(await getPaymentProvider().checkoutUrl(userId, priceKey));
  } catch (e) {
    if (e instanceof PaymentsNotConfiguredError) return redirect(new URL('/pricing?error=payments', request.url));
    console.error('checkout failed', e);
    return redirect(new URL('/pricing?error=checkout', request.url));
  }
}
