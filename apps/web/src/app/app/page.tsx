import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Suspense } from 'react';
import { SetupNotice } from '../../components/SetupNotice';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Disclaimer } from '../../components/ui/Disclaimer';
import { getViewer } from '../../lib/auth';

export const metadata: Metadata = { title: 'Dashboard' };

// Placeholder behind login. The live chart and callout panel (Tasks 20–21) replace it.
export default function AppPage() {
  return (
    <div className="mx-auto max-w-6xl px-5 py-14 sm:px-8">
      <Suspense fallback={<Card className="h-72 animate-pulse" />}>
        <AppGate />
      </Suspense>
      <Disclaimer className="mt-10" />
    </div>
  );
}

async function AppGate() {
  const viewer = await getViewer();
  if (!viewer.configured) return <SetupNotice what="the dashboard" />;
  if (!viewer.userId) redirect('/login?next=/app');
  const pro = viewer.plan === 'pro';
  return (
    <Card className="bg-grid relative overflow-hidden p-8 sm:p-12">
      <div className="relative max-w-xl">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent-bright">Dashboard</p>
        <h1 className="mt-3 text-3xl font-bold tracking-tight text-text sm:text-4xl">The live dashboard is on its way</h1>
        <p className="mt-4 leading-relaxed text-muted">
          This is where the live BTC chart and the callout panel will appear: which way, how strong, the most you should
          pay and how long is left.{' '}
          {pro ? 'As a Pro member you will see each call the moment it is posted.' : 'On the free plan, calls appear 15 minutes after they are posted.'}
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Button href="/results">See the track record</Button>
          {!pro ? <Button href="/pricing" variant="secondary">Go Pro for live calls</Button> : null}
        </div>
      </div>
    </Card>
  );
}
