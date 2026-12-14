import type { MarketKind } from '@dexup/core';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { Dashboard } from '../../components/dash/Dashboard';
import { Card } from '../../components/ui/Card';
import { Disclaimer } from '../../components/ui/Disclaimer';
import { getViewer } from '../../lib/auth';
import type { TodayRow } from '../../lib/dash';
import { getDb } from '../../lib/db/client';
import { publicMode } from '../../lib/env';
import { liveUrl } from '../../lib/liveUrl';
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

async function today(): Promise<TodayRow[]> {
  const db = getDb();
  if (!db) return [];
  try {
    return await todayPublicResults(db, new Date());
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
  // Without Supabase (local dev) the dashboard connects as a guest and gets the free feed.
  if (viewer.configured && !viewer.userId) redirect(`/login?next=${encodeURIComponent(`/app?m=${kind}`)}`);
  return (
    <Dashboard
      initialKind={kind}
      liveUrl={liveUrl()}
      isAdmin={viewer.isAdmin}
      paper={!publicMode()}
      guest={!viewer.configured}
      local={!!viewer.local}
      today={await today()}
    />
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
