import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { PageHeader } from '../../components/PageHeader';
import { PlanCards } from '../../components/PlanCards';
import { Disclaimer } from '../../components/ui/Disclaimer';
import { getViewer } from '../../lib/auth';
import { foundingOffered, getPlanPrices } from '../../lib/payments/planPrices';
import type { PlanPrices } from '../../lib/payments/prices';
import { CheckoutNotice } from './CheckoutNotice';

export const metadata: Metadata = {
  title: 'Pricing',
  description: 'DexUp Pro: live BTC Up/Down callouts for Polymarket, alerts and the full indicator breakdown. Monthly or yearly.',
};

export default async function PricingPage() {
  const prices = await getPlanPrices();
  const founding = foundingOffered();
  return (
    <div className="mx-auto max-w-5xl px-5 py-14 sm:px-8 sm:py-20">
      <PageHeader eyebrow="Pricing" title="One plan: DexUp Pro.">
        Every call the moment it is posted, while the price is still worth paying. Pay monthly or yearly. Check
        the <Link href="/results" className="text-accent-bright hover:underline">full track record</Link> before you decide.
      </PageHeader>
      <Suspense fallback={null}>
        <CheckoutNotice />
      </Suspense>
      <div className="mt-12">
        <Suspense fallback={<PlanCards prices={prices} founding={founding} />}>
          <ViewerPlanCards prices={prices} founding={founding} />
        </Suspense>
      </div>
      <div className="mt-12 grid gap-6 text-sm leading-relaxed text-muted sm:grid-cols-2">
        <p>
          <span className="font-semibold text-text">Can I judge it before I pay?</span> Yes. Live calls are for Pro members only, but
          every settled call stays public on the track record, wins and losses.
        </p>
        <p>
          <span className="font-semibold text-text">Do I need a Polymarket account?</span> To act on a call, yes. Polymarket
          is not available everywhere; check that it is legal where you live.
        </p>
      </div>
      <Disclaimer className="mt-12" />
    </div>
  );
}

/** Same cards, with the visitor's plan (Pro users see "Manage subscription"). */
async function ViewerPlanCards({ prices, founding }: { prices: PlanPrices; founding: boolean }) {
  const { plan, local } = await getViewer();
  return <PlanCards prices={prices} plan={plan} local={local} founding={founding} />;
}
