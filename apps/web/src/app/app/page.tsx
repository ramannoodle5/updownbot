import type { MarketKind } from '@dexup/core';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { Dashboard } from '../../components/dash/Dashboard';
import { SetupNotice } from '../../components/SetupNotice';
import { Card } from '../../components/ui/Card';
import { Disclaimer } from '../../components/ui/Disclaimer';
import { appAccess, practiceView } from '../../lib/access';
import { getViewer } from '../../lib/auth';
import type { TodayRow } from '../../lib/dash';
import { getDb } from '../../lib/db/client';
import { publicMode } from '../../lib/env';
import { liveUrl } from '../../lib/liveUrl';
import { getProfile } from '../../lib/profiles';
import { todayPublicResults } from '../../lib/queries/public';

export const metadata: Metadata = { title: 'Dashboard' };

type SP = Promise<Record<string, string | string[] | undefined>>;

export default function AppPage({ searchParams }: { searchParams: SP }) {
  return (
    <div className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 sm:py-8">
      <Suspense fallback={<DashSkeleton />}>
        <AppGate searchParams={searchParams} />
      </Suspense>
      <footer className="mt-10 border-t border-border/70 pt-5">
        <Disclaimer />
      </footer>
    </div>
  );
}

async function today(practice: boolean): Promise<TodayRow[]> {
  const db = getDb();
  if (!db) return [];
  try {
    return await todayPublicResults(db, new Date(), practice ? 'practice' : 'public');
  } catch (err) {
    console.error('dashboard: today stats query failed', err);
    return [];
  }
}

async function AppGate({ searchParams }: { searchParams: SP }) {
  // Request-time only: "today" reads the clock, which must never be baked into a prerender.
  await connection();
  const sp = await searchParams;
  const kind: MarketKind = sp.m === '15m' ? '15m' : '5m';
  const viewer = await getViewer();
  // Paid only: an active Pro subscription, an admin or the dev-only LOCAL_USER. No guest or free view.
  const access = appAccess(viewer, await billing(viewer.userId, viewer.plan));
  const here = sp.m === '15m' ? '/app?m=15m' : '/app';
  if (access === 'login') redirect(`/login?next=${encodeURIComponent(here)}`);
  if (access === 'subscribe') redirect('/pricing?need=sub');
  if (access === 'renew') redirect('/pricing?need=renew');
  if (access === 'setup') return <AppSetupNotice />;
  return (
    <Dashboard
      initialKind={kind}
      liveUrl={liveUrl()}
      isAdmin={viewer.isAdmin}
      paper={!publicMode()}
      local={!!viewer.local}
      today={await today(practiceView(viewer, publicMode()))}
    />
  );
}

/** Only needed for signed-in users without Pro: did they ever subscribe (renew) or not (subscribe)? */
async function billing(userId: string | null, plan: string) {
  if (!userId || plan === 'pro') return null;
  const db = getDb();
  if (!db) return null;
  try {
    return await getProfile(db, userId);
  } catch (err) {
    console.error('dashboard: profile lookup failed', err);
    return null;
  }
}

/** The dashboard is for Pro members, so it needs sign-in (or, in dev, LOCAL_USER=pro + engine LOCAL_VIEWER=admin). */
function AppSetupNotice() {
  return (
    <div className="mx-auto max-w-xl space-y-3">
      <SetupNotice what="the members' dashboard" />
      <p className="text-sm text-muted">
        For local development, set LOCAL_USER=pro here and LOCAL_VIEWER=admin on the engine instead.
      </p>
    </div>
  );
}

function DashSkeleton() {
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,7fr)_minmax(0,3fr)]">
      <Card className="h-[380px] animate-pulse sm:h-[500px] lg:h-[580px]" />
      <Card className="h-80 animate-pulse" />
    </div>
  );
}
