import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { PageHeader } from '../../components/PageHeader';
import { PlanCards } from '../../components/PlanCards';
import { Disclaimer } from '../../components/ui/Disclaimer';
import { getViewer } from '../../lib/auth';
import { getPlanPrices } from '../../lib/payments/planPrices';
import type { PlanPrices } from '../../lib/payments/prices';
import { CheckoutNotice } from './CheckoutNotice';

export const metadata: Metadata = {
  title: 'Pricing',
  description: 'Free: every DexUp callout 15 minutes late plus the full track record. Pro: live callouts and alerts.',
};

export default async function PricingPage() {
  const prices = await getPlanPrices();
  return (
    <div className="mx-auto max-w-5xl px-5 py-14 sm:px-8 sm:py-20">
      <PageHeader eyebrow="Pricing" title="Simple plans. Same calls.">
        Free members see every call 15 minutes late. Pro members see it the moment it is posted, while the price is
        still worth paying. Check the <Link href="/results" className="text-accent-bright hover:underline">full track record</Link> before you decide.
      </PageHeader>
      <Suspense fallback={null}>
        <CheckoutNotice />
      </Suspense>
      <div className="mt-12">
        <Suspense fallback={<PlanCards prices={prices} />}>
          <ViewerPlanCards prices={prices} />
        </Suspense>
      </div>
      <div className="mt-12 grid gap-6 text-sm leading-relaxed text-muted sm:grid-cols-2">
        <p>
          <span className="font-semibold text-text">Why is free delayed?</span> These markets last 5 or 15 minutes. A call
          that arrives 15 minutes late has already settled, so free members can judge the calls but not act on them.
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
async function ViewerPlanCards({ prices }: { prices: PlanPrices }) {
  const { plan, local } = await getViewer();
  return <PlanCards prices={prices} plan={plan} local={local} />;
}
