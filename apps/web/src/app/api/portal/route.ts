import { getSessionPlan } from '../../../lib/auth';
import { LOCAL_USER_ID } from '../../../lib/env';
import { forbiddenOrigin, sameOrigin } from '../../../lib/origin';
import { getPaymentProvider, NoBillingAccountError, PaymentsNotConfiguredError } from '../../../lib/payments';

function redirect(to: string | URL): Response {
  return new Response(null, { status: 303, headers: { location: String(to) } });
}

/** Form POST from /account → Stripe customer portal. Requires login. */
export async function POST(request: Request): Promise<Response> {
  if (!sameOrigin(request)) return forbiddenOrigin();
  const { userId } = await getSessionPlan();
  if (!userId) return redirect(new URL('/login?next=/account', request.url));
  if (userId === LOCAL_USER_ID) return Response.json({ error: 'local dev account' }, { status: 400 });
  try {
    return redirect(await getPaymentProvider().portalUrl(userId));
  } catch (e) {
    if (e instanceof NoBillingAccountError) return redirect(new URL('/pricing', request.url));
    if (e instanceof PaymentsNotConfiguredError) return redirect(new URL('/account?error=payments', request.url));
    console.error('portal failed', e);
    return redirect(new URL('/account?error=portal', request.url));
  }
}
