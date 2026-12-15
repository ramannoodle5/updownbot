import { INDICATORS, config, type Direction } from '@dexup/core';
import { callHeadline, callSentence, localTime, sideWords, usdPrice } from '../../lib/callCopy';
import { cn } from '../../lib/cn';
import { centsFloor, priceOk } from '../../lib/dash';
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

/** "$16.10": what $10 of shares at `price` pays if the call wins ($1 a share). */
export function payoutOf10(price: number): string {
  return `$${(10 / price).toFixed(2)}`;
}

/**
 * The trade in three rows: ENTRY (buy the called side, the live price against the most it is worth
 * paying), EXIT (hold to the close: on 109 burst calls, every early exit we tested made less), and
 * what $10 pays if it wins.
 */
/** The market's early-exit rule sells on a hard turn (5m burst calls); otherwise the call holds. */
function sellsEarly(kind: CallState['call']['window']['kind']): boolean {
  const r = config.callRules[kind];
  return r !== 'grades' && r.type === 'burst' && r.exitZ !== null;
}

/** "$6.61": what $10 of shares bought at `entry` fetch when sold at `bid`. */
export function backOf10(entry: number, bid: number): string {
  return `$${((10 / entry) * bid).toFixed(2)}`;
}

function TradeBox({ c, ask, sold }: { c: CallState['call']; ask: number | null; sold: LiveEvent | null }) {
  const t = TONE[c.direction];
  const price = ask ?? c.askAtPublish;
  const ok = ask === null || priceOk(ask, c.maxPrice);
  const row = 'grid grid-cols-[4.25rem_1fr] items-baseline gap-x-3 py-2.5';
  const label = 'text-[0.7rem] font-bold uppercase tracking-[0.14em] text-muted';
  return (
    <div data-testid="trade-box" className="mt-4 divide-y divide-border rounded-xl border border-border bg-surface-2/60 px-3.5">
      <div className={row} data-testid="trade-entry">
        <span className={label}>Entry</span>
        <p className="flex flex-wrap items-baseline gap-x-2 tabular-nums">
          <span className={cn('text-lg font-extrabold', t.text)}>Buy {c.direction}</span>
          {ask !== null ? (
            <span data-testid="poly-now" className={cn('inline-flex items-center gap-1 text-lg font-bold', ok ? 'text-text' : 'text-down')}>
              {cents(ask)} now
              <Icon name={ok ? 'check' : 'x'} label={ok ? 'worth it' : 'too high'} weight={3} className={ok ? 'text-accent-bright' : 'text-down'} />
            </span>
          ) : null}
          <span className="text-xs text-muted">{ok ? `worth it up to ${centsFloor(c.maxPrice)}` : `too high now · worth it up to ${centsFloor(c.maxPrice)}`}</span>
        </p>
      </div>
      {sold ? (
        <div className={row} data-testid="trade-exit" role="alert">
          <span className={cn(label, 'text-down')}>Exit</span>
          <p className="leading-snug">
            <span className="rounded bg-down px-2 py-0.5 text-lg font-extrabold text-white">SELL {c.direction} now</span>
            {sold.value > 0 ? <span className="ml-2 text-lg font-bold tabular-nums text-text">about {cents(sold.value)}</span> : null}
            <span className="mt-1 block text-sm text-muted">Bitcoin turned hard against the call: get out early.</span>
          </p>
        </div>
      ) : (
        <div className={row} data-testid="trade-exit">
          <span className={label}>Exit</span>
          <p className="text-sm leading-snug text-text">
            <span className="font-bold">Hold to {localTime(c.window.end)}</span>
            <span className="text-muted"> · pays $1 a share if Bitcoin is {sideWords(c.direction).toLowerCase()} {usdPrice(c.priceToBeat)}</span>
            {sellsEarly(c.window.kind) ? <span className="text-muted">, unless a SELL comes first</span> : null}
          </p>
        </div>
      )}
      <div className={row} data-testid="trade-payout">
        <span className={label}>$10 {sold ? 'back' : 'pays'}</span>
        {sold && sold.value > 0 ? (
          <p className="tabular-nums">
            <span className="text-lg font-extrabold text-text">{backOf10(c.askAtPublish, sold.value)}</span>
            <span className="text-sm text-muted"> if you sell at {cents(sold.value)}</span>
          </p>
        ) : (
          <p className="tabular-nums">
            <span className="text-lg font-extrabold text-accent-bright">{payoutOf10(price)}</span>
            <span className="text-sm text-muted"> if it wins</span>
          </p>
        )}
      </div>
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
 * plain sentence, the grade and win chance, the trade (entry, exit, what $10 pays), agreement, three
 * reasons, and a link to the exact market. The one early exit is the measured SELL (5m: a hard turn
 * against the call); otherwise the call holds to the close.
 */
export function CalloutPanel({ active, events = [], ask }: { active: CallState; events?: LiveEvent[]; ask: number | null }) {
  const c = active.call;
  const sold = events.find((e) => e.callId === c.id && e.type === 'EXIT') ?? null;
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
        <div className="mt-4 flex items-center gap-3">
          <GradeBadge grade={c.grade as ShownGrade} size="lg" />
          <p className="tabular-nums text-lg font-semibold text-text">{`win chance ${Math.round(c.p * 100)}%`}</p>
        </div>
        <TradeBox c={c} ask={ask} sold={sold} />
        <AgreementMeter agree={c.agree} total={INDICATORS.length} className="mt-5" />
        <ul className="mt-4 space-y-1.5 text-sm text-text/90">
          {c.reasons.slice(0, 3).map((r) => (
            <li key={r} className="flex gap-2"><Icon name="chevronRight" className="mt-0.5 text-accent-bright" />{r}</li>
          ))}
        </ul>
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
