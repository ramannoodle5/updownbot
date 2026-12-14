import type { Viewer } from './auth';

/** The billing fields of a profile that tell "never subscribed" from "subscription ended". */
export interface BillingHistory {
  plan: string;
  planUntil: Date | null;
  stripeCustomerId: string | null;
}

/**
 * Who may open /app. DexUp is paid only: an active Pro subscription, an admin (ADMIN_USER_IDS)
 * or the dev-only LOCAL_USER session.
 * - `login`: signed out → /login?next=/app
 * - `subscribe`: signed in, never subscribed → /pricing ("Subscribe to see live calls")
 * - `renew`: signed in, the subscription ended → /pricing ("Your subscription has ended")
 * - `setup`: sign-in is not configured on this server (and no LOCAL_USER) → a setup notice
 */
export type AppAccess = 'ok' | 'login' | 'subscribe' | 'renew' | 'setup';

export function appAccess(
  viewer: Pick<Viewer, 'configured' | 'userId' | 'plan' | 'isAdmin' | 'local'>,
  billing: BillingHistory | null,
): AppAccess {
  if (viewer.local || viewer.isAdmin) return 'ok';
  if (!viewer.userId) return viewer.configured ? 'login' : 'setup';
  if (viewer.plan === 'pro') return 'ok';
  const hadPlan = !!billing && (billing.plan === 'pro' || billing.planUntil !== null || billing.stripeCustomerId !== null);
  return hadPlan ? 'renew' : 'subscribe';
}
