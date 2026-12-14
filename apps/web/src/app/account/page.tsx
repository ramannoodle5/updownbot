import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Suspense } from 'react';
import { PageHeader } from '../../components/PageHeader';
import { SetupNotice } from '../../components/SetupNotice';
import { Badge } from '../../components/ui/Badge';
import { Button, buttonClass } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { getViewer } from '../../lib/auth';
import { getDb } from '../../lib/db/client';
import { utc } from '../../lib/format';
import { getProfile } from '../../lib/profiles';

export const metadata: Metadata = { title: 'Account' };

export default function AccountPage() {
  return (
    <div className="mx-auto max-w-3xl px-5 py-14 sm:px-8 sm:py-20">
      <PageHeader eyebrow="Account" title="Your plan" />
      <div className="mt-10">
        <Suspense fallback={<Card className="h-56 animate-pulse" />}>
          <AccountPanel />
        </Suspense>
      </div>
    </div>
  );
}

async function AccountPanel() {
  const viewer = await getViewer();
  if (viewer.local) return <LocalAccount email={viewer.email} />;
  if (!viewer.configured) return <SetupNotice />;
  if (!viewer.userId) redirect('/login?next=/account');

  const db = getDb();
  const profile = db ? await getProfile(db, viewer.userId) : null;
  const pro = viewer.plan === 'pro';

  return (
    <div className="flex flex-col gap-6">
      <Card className="p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-sm text-muted">Signed in as</p>
            <p className="mt-1 text-lg font-semibold text-text">{viewer.email ?? 'your account'}</p>
          </div>
          <Badge tone={pro ? 'accent' : 'neutral'} className="px-3 py-1 text-sm">{pro ? 'Pro' : 'No active plan'}</Badge>
        </div>
        <div className="mt-6 border-t border-border pt-6 text-sm leading-relaxed text-muted">
          {pro ? (
            <p>
              You get live callouts the moment they are posted, alerts and the full indicator breakdown.
              {profile?.planUntil ? <> Your current period runs until <span className="tabular-nums text-text">{utc(profile.planUntil)}</span>.</> : null}
            </p>
          ) : (
            <p>
              {profile?.stripeCustomerId || profile?.planUntil
                ? 'Your subscription has ended. Renew to get live callouts again.'
                : 'You do not have a subscription yet. Live callouts are for DexUp Pro members.'}{' '}
              The settled track record stays public.
            </p>
          )}
        </div>
        <div className="mt-6 flex flex-wrap gap-3">
          {pro || profile?.stripeCustomerId ? (
            <form action="/api/portal" method="post">
              <button type="submit" className={buttonClass('secondary')}>Manage billing</button>
            </form>
          ) : null}
          {!pro ? <Button href="/pricing">{profile?.stripeCustomerId || profile?.planUntil ? 'Renew' : 'Get DexUp Pro'}</Button> : <Button href="/app">Open the app</Button>}
        </div>
      </Card>
      <form action="/auth/signout" method="post">
        <button type="submit" className={buttonClass('ghost', 'sm')}>Sign out</button>
      </form>
    </div>
  );
}

function LocalAccount({ email }: { email: string | null }) {
  return (
    <Card className="p-6 sm:p-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-sm text-muted">Signed in as</p>
          <p className="mt-1 text-lg font-semibold text-text">{email}</p>
        </div>
        <Badge tone="accent" className="px-3 py-1 text-sm">Pro (local dev)</Badge>
      </div>
      <p className="mt-6 border-t border-border pt-6 text-sm leading-relaxed text-muted">
        Local dev account, not a real subscription. It exists only while LOCAL_USER=pro is set and Supabase is not configured.
      </p>
      <div className="mt-6">
        <Button href="/app">Open the app</Button>
      </div>
    </Card>
  );
}
