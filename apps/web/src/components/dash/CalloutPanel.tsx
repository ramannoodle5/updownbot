import { INDICATORS } from '@dexup/core';
import { cents, polymarketUrl } from '../../lib/format';
import { centsFloor, priceOk } from '../../lib/dash';
import type { CallState, LiveEvent } from '../../lib/live';
import { buttonClass } from '../ui/Button';
import { Card } from '../ui/Card';
import { Countdown } from '../ui/Countdown';
import { DirectionPill } from '../ui/DirectionPill';
import { GradeBadge, type ShownGrade } from '../ui/GradeBadge';
import { AgreementMeter } from './AgreementMeter';

function Banner({ ev, direction }: { ev: LiveEvent; direction: 'UP' | 'DOWN' }) {
  if (ev.type === 'WARNING') {
    return (
      <div role="alert" className="rounded-xl border border-down/50 bg-bg px-3.5 py-3 text-sm">
        <p className="font-semibold text-down">⚠ Momentum turned against this call</p>
        <p className="mt-1 text-muted">If you hold, you can sell on Polymarket. The call is still graded on the final result.</p>
      </div>
    );
  }
  return (
    <div role="alert" className="rounded-xl border border-accent/60 bg-bg px-3.5 py-3 text-sm">
      <p className="font-semibold text-text">⚡ {direction} is at {cents(ev.value)}</p>
      <p className="mt-1 text-muted">You can lock in profit by selling now, or hold for $1 at the close. Either way the call is graded on the result.</p>
    </div>
  );
}

/**
 * The active call (spec §6.1): direction, grade, win chance, the most it is worth paying, the live
 * Polymarket price with ✓/✗ (hidden when no live ask), agreement, three reasons, warnings and the
 * lock-in nudge, a countdown and a link to the exact market.
 */
export function CalloutPanel({ active, events, ask }: { active: CallState; events: LiveEvent[]; ask: number | null }) {
  const c = active.call;
  const ok = ask !== null && priceOk(ask, c.maxPrice);
  return (
    <Card glow className="relative p-5 sm:p-6" data-testid="callout-panel">
      <div className="flex items-center justify-between gap-3 text-xs">
        <span className="font-semibold uppercase tracking-[0.16em] text-accent-bright">Live call</span>
        <span className="text-muted">closes in <Countdown toSec={c.window.end} className="text-sm" /></span>
      </div>
      <div className="mt-4 flex items-center justify-between">
        <DirectionPill dir={c.direction} size="lg" />
        <GradeBadge grade={c.grade as ShownGrade} size="lg" />
      </div>
      <div className="mt-5 space-y-1.5 text-base text-muted">
        <p className="tabular-nums text-lg font-semibold text-text">{`win chance ${Math.round(c.p * 100)}%`}</p>
        <p className="tabular-nums font-semibold text-text">{`worth it up to ${centsFloor(c.maxPrice)}`}</p>
        {ask !== null ? (
          <p data-testid="poly-now">
            Polymarket now:{' '}
            <span className={ok ? 'tabular-nums font-semibold text-accent-bright' : 'tabular-nums font-semibold text-down'}>
              {cents(ask)} {ok ? '✓' : '✗'}
            </span>
            <span className="ml-2 text-xs">{ok ? 'still worth it' : 'price too high now'}</span>
          </p>
        ) : null}
      </div>
      <AgreementMeter agree={c.agree} total={INDICATORS.length} className="mt-5" />
      <ul className="mt-4 space-y-1.5 text-sm text-text/90">
        {c.reasons.slice(0, 3).map((r) => (
          <li key={r} className="flex gap-2"><span className="text-accent-bright" aria-hidden="true">▸</span>{r}</li>
        ))}
      </ul>
      {events.length ? (
        <div className="mt-4 space-y-2">
          {events.map((e) => <Banner key={e.type} ev={e} direction={c.direction} />)}
        </div>
      ) : null}
      <a
        href={polymarketUrl(c.window.slug)}
        target="_blank"
        rel="noopener noreferrer"
        className={buttonClass('primary', 'md', 'mt-5 w-full')}
      >
        Open on Polymarket <span aria-hidden="true">↗</span>
      </a>
    </Card>
  );
}
