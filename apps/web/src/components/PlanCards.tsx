import { formatPrice, yearlySavingPct, type PlanPrices } from '../lib/payments/prices';
import { cn } from '../lib/cn';
import { Badge } from './ui/Badge';
import { Button, buttonClass } from './ui/Button';
import { Card } from './ui/Card';

const FREE = [
  'Every callout, shown 15 minutes after it is posted',
  'The full public track record, wins and losses',
  'Share images for every settled call',
];

const PRO = [
  'Live callouts the moment they are posted',
  'Both markets: BTC 5-minute and 15-minute',
  'Alerts in the tab and push notifications (A+ only if you like)',
  'The full indicator breakdown behind each call',
];

function Check({ bright }: { bright?: boolean }) {
  return (
    <svg viewBox="0 0 20 20" className={cn('mt-0.5 size-4 shrink-0', bright ? 'text-accent-bright' : 'text-muted')} aria-hidden="true">
      <path d="M5 10.5 8.5 14 15 6.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function CheckoutButton({ priceKey, label, primary }: { priceKey: 'pro_monthly' | 'pro_yearly'; label: string; primary?: boolean }) {
  return (
    <form action="/api/checkout" method="post" className="w-full">
      <input type="hidden" name="priceKey" value={priceKey} />
      <button type="submit" className={buttonClass(primary ? 'primary' : 'secondary', 'lg', 'w-full')}>{label}</button>
    </form>
  );
}

/**
 * Free vs Pro. With `teaser`, Pro links to /pricing instead of showing checkout buttons.
 * A Pro user gets "Manage subscription" (billing portal) instead of a second checkout.
 */
export function PlanCards({ prices, teaser, plan, local }: { prices: PlanPrices; teaser?: boolean; plan?: 'free' | 'pro'; local?: boolean }) {
  const m = prices.pro_monthly;
  const y = prices.pro_yearly;
  const saving = yearlySavingPct(m, y);
  return (
    <div className="grid gap-5 md:grid-cols-2">
      <Card className="flex flex-col p-6 sm:p-8">
        <h3 className="text-lg font-semibold text-text">Free</h3>
        <p className="mt-1 text-sm text-muted">See how the calls do before you pay anything.</p>
        <p className="mt-6 text-4xl font-bold tracking-tight text-text">$0</p>
        <ul className="mt-6 flex-1 space-y-3 text-sm text-text/90">
          {FREE.map((f) => <li key={f} className="flex gap-3"><Check />{f}</li>)}
        </ul>
        <Button href="/login" variant="secondary" size="lg" className="mt-8 w-full">Create a free account</Button>
      </Card>

      <Card glow className="relative flex flex-col p-6 sm:p-8">
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-semibold text-text">Pro</h3>
          <Badge tone="accent">Live calls</Badge>
        </div>
        <p className="mt-1 text-sm text-muted">Every call as it happens, while the price is still worth it.</p>
        <div className="mt-6 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          {m ? (
            <>
              <span className="tabular-nums text-4xl font-bold tracking-tight text-text">{formatPrice(m)}</span>
              <span className="text-sm text-muted">per month</span>
            </>
          ) : (
            <span className="text-base text-muted">Price shown at checkout</span>
          )}
        </div>
        {y ? (
          <p className="mt-1 text-sm text-muted">
            or <span className="tabular-nums text-text">{formatPrice(y)}</span> per year
            {saving && saving > 0 ? <span className="text-accent-bright"> (save {saving}%)</span> : null}
          </p>
        ) : null}
        <ul className="mt-6 flex-1 space-y-3 text-sm text-text/90">
          {PRO.map((f) => <li key={f} className="flex gap-3"><Check bright />{f}</li>)}
          <li className="flex gap-3"><Check bright />Everything in Free</li>
        </ul>
        <div className="mt-8 flex flex-col gap-3">
          {teaser ? (
            <Button href="/pricing" size="lg" className="w-full">See Pro plans</Button>
          ) : local ? (
            <p className="text-sm font-medium text-accent-bright">You&apos;re on Pro (local dev account, not a real subscription).</p>
          ) : plan === 'pro' ? (
            <>
              <p className="text-sm font-medium text-accent-bright">You are on Pro.</p>
              <form action="/api/portal" method="post" className="w-full">
                <button type="submit" className={buttonClass('secondary', 'lg', 'w-full')}>Manage subscription</button>
              </form>
            </>
          ) : (
            <>
              <CheckoutButton priceKey="pro_monthly" label="Go Pro monthly" primary />
              <CheckoutButton priceKey="pro_yearly" label={saving && saving > 0 ? `Go Pro yearly (save ${saving}%)` : 'Go Pro yearly'} />
            </>
          )}
        </div>
        <p className="mt-4 text-xs text-muted">Cancel any time from your account. DexUp never places trades for you.</p>
      </Card>
    </div>
  );
}
