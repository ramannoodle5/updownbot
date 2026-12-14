import type React from 'react';
import type { PriceKey } from '../lib/payments/provider';
import { formatPrice, yearlySavingPct, type PlanPrices, type PriceInfo } from '../lib/payments/prices';
import { cn } from '../lib/cn';
import { Badge } from './ui/Badge';
import { Button, buttonClass } from './ui/Button';
import { Card } from './ui/Card';

const PRO = [
  'Live callouts the moment they are posted',
  'Both markets: BTC 5-minute and 15-minute',
  'Alerts in the tab and push notifications (A+ only if you like)',
  'The full indicator breakdown behind each call',
  'The live dashboard and chart, with every call graded',
];

function Check({ bright }: { bright?: boolean }) {
  return (
    <svg viewBox="0 0 20 20" className={cn('mt-0.5 size-4 shrink-0', bright ? 'text-accent-bright' : 'text-muted')} aria-hidden="true">
      <path d="M5 10.5 8.5 14 15 6.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function CheckoutButton({ priceKey, label, primary }: { priceKey: PriceKey; label: string; primary?: boolean }) {
  return (
    <form action="/api/checkout" method="post" className="w-full">
      <input type="hidden" name="priceKey" value={priceKey} />
      <button type="submit" className={buttonClass(primary ? 'primary' : 'secondary', 'lg', 'w-full')}>{label}</button>
    </form>
  );
}

const PER: Record<PriceInfo['interval'], string> = { day: 'per day', week: 'per week', month: 'per month', year: 'per year' };

function Price({ price }: { price: PriceInfo | null }) {
  return (
    <div className="mt-6 flex flex-wrap items-baseline gap-x-3 gap-y-1">
      {price ? (
        <>
          <span className="tabular-nums text-4xl font-bold tracking-tight text-text">{formatPrice(price)}</span>
          <span className="text-sm text-muted">{PER[price.interval]}</span>
        </>
      ) : (
        <span className="text-base text-muted">Price shown at checkout</span>
      )}
    </div>
  );
}

type Action = 'checkout' | 'teaser' | 'none';

function PlanCard(props: {
  title: string;
  badge?: string;
  blurb: string;
  price: PriceInfo | null;
  note?: React.ReactNode;
  priceKey: PriceKey;
  cta: string;
  action: Action;
  glow?: boolean;
  primary?: boolean;
}) {
  const { title, badge, blurb, price, note, priceKey, cta, action, glow, primary } = props;
  return (
    <Card glow={glow} className="relative flex flex-col p-6 sm:p-8">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-lg font-semibold text-text">{title}</h3>
        {badge ? <Badge tone="accent">{badge}</Badge> : null}
      </div>
      <p className="mt-1 text-sm text-muted">{blurb}</p>
      <Price price={price} />
      {note ? <p className="mt-1 text-sm text-muted">{note}</p> : null}
      <ul className="mt-6 flex-1 space-y-3 text-sm text-text/90">
        {PRO.map((f) => <li key={f} className="flex gap-3"><Check bright />{f}</li>)}
      </ul>
      {action === 'checkout' ? (
        <div className="mt-8"><CheckoutButton priceKey={priceKey} label={cta} primary={primary} /></div>
      ) : action === 'teaser' ? (
        <Button href="/pricing" size="lg" variant={primary ? 'primary' : 'secondary'} className="mt-8 w-full">{cta}</Button>
      ) : null}
    </Card>
  );
}

/**
 * DexUp is paid only: Pro monthly and Pro yearly, plus a Founding card when STRIPE_PRICE_FOUNDING
 * is set. Every amount comes from Stripe. With `teaser`, buttons link to /pricing instead of checkout.
 * A Pro user gets "Manage subscription" (billing portal) instead of a second checkout.
 */
export function PlanCards({ prices, teaser, plan, local, founding }: {
  prices: PlanPrices;
  teaser?: boolean;
  plan?: 'free' | 'pro';
  local?: boolean;
  /** Show the founding offer (STRIPE_PRICE_FOUNDING is set), even if its price could not be read. */
  founding?: boolean;
}) {
  const m = prices.pro_monthly;
  const y = prices.pro_yearly;
  const saving = yearlySavingPct(m, y);
  const showFounding = !!founding || prices.founding !== null;
  const subscribed = !teaser && (local || plan === 'pro');
  const action: Action = teaser ? 'teaser' : subscribed ? 'none' : 'checkout';
  return (
    <div>
      {subscribed ? (
        <Card className="mb-5 flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
          {local ? (
            <p className="text-sm font-medium text-accent-bright">You&apos;re on Pro (local dev account, not a real subscription).</p>
          ) : (
            <>
              <p className="text-sm font-medium text-accent-bright">You are on DexUp Pro.</p>
              <form action="/api/portal" method="post">
                <button type="submit" className={buttonClass('secondary', 'md')}>Manage subscription</button>
              </form>
            </>
          )}
        </Card>
      ) : null}
      <div className={cn('grid gap-5', showFounding ? 'md:grid-cols-3' : 'md:grid-cols-2')}>
        <PlanCard
          title="Pro monthly"
          blurb="Every call as it happens, while the price is still worth it."
          price={m}
          priceKey="pro_monthly"
          cta={teaser ? 'Get DexUp Pro' : 'Subscribe monthly'}
          action={action}
          primary={!showFounding}
          glow={!showFounding}
          badge="Live calls"
        />
        <PlanCard
          title="Pro yearly"
          blurb="The same Pro access, billed once a year."
          price={y}
          note={saving && saving > 0 ? <span className="text-accent-bright">Save {saving}% against monthly</span> : undefined}
          priceKey="pro_yearly"
          cta={teaser ? 'See yearly plan' : saving && saving > 0 ? `Subscribe yearly (save ${saving}%)` : 'Subscribe yearly'}
          action={action}
        />
        {showFounding ? (
          <PlanCard
            title="Founding member, locked for life"
            badge="First 100"
            blurb="Full Pro at the founding price, kept for as long as you stay subscribed."
            price={prices.founding}
            note="Only for the first 100 members."
            priceKey="founding"
            cta={teaser ? 'Become a founding member' : 'Become a founding member'}
            action={action}
            primary
            glow
          />
        ) : null}
      </div>
      <p className="mt-5 text-center text-xs text-muted">
        Cancel any time from your account. DexUp never places trades for you. The settled track record is always public.
      </p>
    </div>
  );
}
