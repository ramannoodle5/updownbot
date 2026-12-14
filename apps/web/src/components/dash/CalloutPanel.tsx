import { INDICATORS, type Direction } from '@dexup/core';
import { callHeadline, callSentence, outcomeWord } from '../../lib/callCopy';
import { cn } from '../../lib/cn';
import { centsFloor, priceOk, type CallSlot } from '../../lib/dash';
import { cents, marketLabel, polymarketUrl } from '../../lib/format';
import type { CallState, LiveEvent } from '../../lib/live';
import { buttonClass } from '../ui/Button';
import { Card } from '../ui/Card';
import { Countdown } from '../ui/Countdown';
import { GradeBadge, type ShownGrade } from '../ui/GradeBadge';
import { Icon, type IconName } from '../ui/Icon';
import { AgreementMeter } from './AgreementMeter';

const TONE: Record<Direction, { text: string; box: string; disc: string; icon: IconName }> = {
  UP: { text: 'text-accent-bright', box: 'border-accent/60 bg-accent/10', disc: 'bg-accent/20 ring-accent/50', icon: 'arrowUp' },
  DOWN: { text: 'text-down', box: 'border-down/60 bg-down/10', disc: 'bg-down/20 ring-down/50', icon: 'arrowDown' },
};

function Banner({ ev, direction }: { ev: LiveEvent; direction: Direction }) {
  if (ev.type === 'WARNING') {
    return (
      <div role="alert" className="rounded-xl border border-down/50 bg-bg px-3.5 py-3 text-sm">
        <p className="flex items-center gap-2 font-semibold text-down"><Icon name="alert" />Momentum turned against this call</p>
        <p className="mt-1 text-muted">If you hold, you can sell on Polymarket. The call is still graded on the final result.</p>
      </div>
    );
  }
  return (
    <div role="alert" className="rounded-xl border border-accent/60 bg-bg px-3.5 py-3 text-sm">
      <p className="flex items-center gap-2 font-semibold text-text"><Icon name="bolt" className="text-accent-bright" />{direction} is at {cents(ev.value)}</p>
      <p className="mt-1 text-muted">You can lock in profit by selling now, or hold for $1 at the close. Either way the call is graded on the result.</p>
    </div>
  );
}

/** The big headline block: "CALL: DOWN" with the arrow, and the call as one plain sentence. */
function CallHeadline({ c, size = 'lg' }: { c: CallState['call']; size?: 'lg' | 'md' }) {
  const t = TONE[c.direction];
  return (
    <div data-testid="call-headline" data-dir={c.direction} className={cn('rounded-xl border px-4 py-4 sm:px-5', t.box, t.text)}>
      <div className="flex items-center gap-3 sm:gap-4">
        <span className={cn('grid shrink-0 place-items-center rounded-full ring-1', t.disc, size === 'lg' ? 'size-14 sm:size-16' : 'size-11')}>
          <Icon name={t.icon} weight={3} className={size === 'lg' ? 'size-9 sm:size-10' : 'size-7'} />
        </span>
        <h2 className={cn('whitespace-nowrap font-extrabold leading-none tracking-tight', size === 'lg' ? 'text-[1.85rem] sm:text-[2.25rem]' : 'text-2xl')}>
          {callHeadline(c.direction)}
        </h2>
      </div>
      <p data-testid="call-sentence" className={cn('mt-3 font-medium leading-snug text-text', size === 'lg' ? 'text-base sm:text-lg' : 'text-sm')}>
        {callSentence(c)}
      </p>
    </div>
  );
}

/**
 * The active call (spec §6.1), big and unmistakable: "CALL: DOWN" with the arrow and the call in one
 * plain sentence, then the grade, win chance, the most it is worth paying, the live Polymarket price
 * (hidden when no live ask), "Locked in · holds to settle" (one call per window), agreement, three
 * reasons, warnings and the lock-in nudge, and a link to the exact market.
 */
export function CalloutPanel({ active, events, ask }: { active: CallState; events: LiveEvent[]; ask: number | null }) {
  const c = active.call;
  const ok = ask !== null && priceOk(ask, c.maxPrice);
  return (
    <Card glow id="live-call" className="relative scroll-mt-4 p-3 pb-5 sm:p-4 sm:pb-6" data-testid="callout-panel" data-dir={c.direction}>
      <div className="flex items-center justify-between gap-3 px-2 pt-1 text-xs">
        <span className="inline-flex items-center gap-2 font-semibold uppercase tracking-[0.16em] text-accent-bright">
          <span className="size-2 rounded-full bg-accent-bright animate-pulse-dot" aria-hidden="true" />
          Live call · {marketLabel(c.window.kind)}
        </span>
        <span className="text-muted">closes in <Countdown toSec={c.window.end} className="text-sm" /></span>
      </div>
      <div className="mt-3">
        <CallHeadline c={c} />
      </div>
      <div className="px-2">
        <div className="mt-4 flex items-center gap-4">
          <GradeBadge grade={c.grade as ShownGrade} size="lg" />
          <div className="min-w-0 space-y-0.5 tabular-nums">
            <p className="text-lg font-semibold text-text">{`win chance ${Math.round(c.p * 100)}%`}</p>
            <p className="font-semibold text-text">{`worth it up to ${centsFloor(c.maxPrice)}`}</p>
          </div>
        </div>
        {ask !== null ? (
          <p data-testid="poly-now" className="mt-3 flex flex-wrap items-center gap-x-1.5 text-sm text-muted">
            Polymarket now:
            <span className={cn('inline-flex items-center gap-1 tabular-nums text-base font-semibold', ok ? 'text-accent-bright' : 'text-down')}>
              {cents(ask)}
              <Icon name={ok ? 'check' : 'x'} label={ok ? 'worth it' : 'too high'} weight={3} />
            </span>
            <span className="text-xs">{ok ? 'still worth it' : 'price too high now'}</span>
          </p>
        ) : null}
        <p
          data-testid="locked-chip"
          className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-border bg-surface-2 px-3 py-1 text-xs font-semibold text-text"
        >
          <Icon name="lock" className="size-3.5 text-accent-bright" />Locked in · holds to settle
        </p>
        <AgreementMeter agree={c.agree} total={INDICATORS.length} className="mt-5" />
        <ul className="mt-4 space-y-1.5 text-sm text-text/90">
          {c.reasons.slice(0, 3).map((r) => (
            <li key={r} className="flex gap-2"><Icon name="chevronRight" className="mt-0.5 text-accent-bright" />{r}</li>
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
          className={buttonClass('primary', 'md', 'mt-5 w-full gap-1.5')}
        >
          Open on Polymarket <Icon name="externalLink" className="size-4" />
        </a>
      </div>
    </Card>
  );
}

const RESULT: Record<'WIN' | 'LOSS' | 'VOID', { icon: IconName; cls: string }> = {
  WIN: { icon: 'check', cls: 'border-accent/60 bg-accent/10 text-accent-bright' },
  LOSS: { icon: 'x', cls: 'border-down/60 bg-down/10 text-down' },
  VOID: { icon: 'minus', cls: 'border-border bg-surface-2 text-muted' },
};

/**
 * The window of the call closed. `settling`: the same call, waiting for its result (never a new read).
 * `settled`: Won / Lost / Void for about 10 s; then the panel goes back to the current window
 * (no call yet, with the next window's countdown) unless it already has a call.
 */
export function SettledPanel({ slot }: { slot: CallSlot }) {
  const c = slot.call.call;
  const outcome = slot.state === 'settled' ? slot.call.outcome : null;
  return (
    <Card className="p-3 pb-5 sm:p-4 sm:pb-6" data-testid="settled-panel" data-state={slot.state} data-outcome={outcome ?? undefined}>
      <p className="px-2 pt-1 text-xs font-semibold uppercase tracking-[0.16em] text-muted">{marketLabel(c.window.kind)} · window closed</p>
      {outcome ? (
        <div className={cn('mt-3 flex items-center gap-4 rounded-xl border px-4 py-5', RESULT[outcome].cls)}>
          <span className="grid size-14 shrink-0 place-items-center rounded-full bg-current/15">
            <Icon name={RESULT[outcome].icon} weight={3} className="size-9" />
          </span>
          <div className="min-w-0">
            <h2 className="text-[2.15rem] font-extrabold leading-none tracking-tight">{outcomeWord(outcome)}</h2>
            <p className="mt-2 text-sm font-medium text-text">{`${callHeadline(c.direction)} · grade ${c.grade}`}</p>
            <p className="mt-0.5 text-xs text-muted">{`Called: ${callSentence(c)}`}</p>
          </div>
        </div>
      ) : (
        <>
          <p className="mt-3 flex items-center gap-2 px-2 text-sm font-semibold text-text">
            <Icon name="clock" className="text-muted" />Window closed: waiting for the result
          </p>
          <div className="mt-3">
            <CallHeadline c={c} size="md" />
          </div>
        </>
      )}
    </Card>
  );
}

/**
 * Phones only (the panel sits below the chart there): the active call in one line above the chart,
 * so it is the first thing on screen. It is the same call, linking down to its panel.
 */
export function CallStrip({ active }: { active: CallState }) {
  const c = active.call;
  const t = TONE[c.direction];
  return (
    <a
      href="#live-call"
      data-testid="call-strip"
      className={cn('flex items-center gap-3 rounded-xl border px-3 py-2.5 lg:hidden', t.box, t.text)}
    >
      <Icon name={t.icon} weight={3} className="size-7" />
      <span className="min-w-0 flex-1">
        <span className="block text-lg font-extrabold leading-tight">{callHeadline(c.direction)}</span>
        <span className="block text-xs font-medium leading-snug text-text">{callSentence(c)}</span>
      </span>
      <GradeBadge grade={c.grade as ShownGrade} size="sm" />
    </a>
  );
}
