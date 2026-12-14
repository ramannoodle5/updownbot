import type { MarketWindow } from '@dexup/core';
import type { ScanMessage } from '../../lib/live';
import { callWindowRule, whyNoCall, type ScanRead } from '../../lib/scanReason';
import { Button, buttonClass } from '../ui/Button';
import { Card } from '../ui/Card';
import { AgreementMeter } from './AgreementMeter';

/** Before the gateway states the plan: neither a live call nor the subscription notice. */
export function ConnectingPanel() {
  return (
    <Card className="p-5 sm:p-6" data-testid="connecting-panel">
      <p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">Live call</p>
      <p className="mt-3 text-lg font-semibold text-text">Connecting…</p>
      <p className="mt-2 text-sm text-muted">Checking your plan and loading the live feed.</p>
    </Card>
  );
}

export type EndedReason = 'ended' | 'auth' | 'local';

/**
 * The gateway refused this tab (DexUp is paid only, so there is nothing to show without Pro).
 * Subscribers never see this; /app sends non-subscribers to /pricing before the dashboard loads,
 * so in practice it means the subscription ended while the tab was open.
 */
export function EndedPanel({ reason }: { reason: EndedReason }) {
  return (
    <Card className="p-5 sm:p-6" data-testid="ended-panel">
      <p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">Live call</p>
      {reason === 'auth' ? (
        <>
          <p className="mt-3 text-lg font-semibold leading-snug text-text">We could not confirm your sign-in.</p>
          <p className="mt-2 text-sm leading-relaxed text-muted">Sign out and back in to load the live calls.</p>
          <form action="/auth/signout" method="post" className="mt-5">
            <button type="submit" className={buttonClass('primary', 'md', 'w-full')}>Sign out</button>
          </form>
        </>
      ) : reason === 'local' ? (
        <>
          <p className="mt-3 text-lg font-semibold leading-snug text-text">The engine refused this local session.</p>
          <p className="mt-2 text-sm leading-relaxed text-muted">
            Start the engine with LOCAL_VIEWER=admin (dev only) to see the live feed without sign-in.
          </p>
        </>
      ) : (
        <>
          <p className="mt-3 text-lg font-semibold leading-snug text-text">Your subscription has ended</p>
          <p className="mt-2 text-sm leading-relaxed text-muted">
            Renew to get live calls again. The settled track record stays public.
          </p>
          <Button href="/pricing" className="mt-5 w-full">Renew</Button>
        </>
      )}
    </Card>
  );
}

/**
 * No active call. Pro: "Scanning…" with a live agreement meter and a plain line on why there is no
 * call yet (too weak, price too high, warming up, outside the callable part of the window).
 * C/D grades and their win chance are internal: Pro sees "below B" and "—"; `admin` sees everything.
 */
export function ScanningPanel({ paper, scan, window, nowSec, admin = false }: {
  paper: boolean;
  scan: ScanMessage | null;
  window?: MarketWindow | null;
  nowSec?: number;
  /** ADMIN_USER_IDS or the dev LOCAL_USER: shows the C/D letter and p. */
  admin?: boolean;
}) {
  const read = whyNoCall(scan as ScanRead | null, {
    // No clock yet (first render): skip the timing check rather than read Date.now() during render.
    nowSec: nowSec ?? 0,
    window: nowSec === undefined ? null : window ?? null,
  }, { admin });
  if (paper) {
    return (
      <Card className="p-5 sm:p-6" data-testid="paper-panel">
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">Live call</p>
        <p className="mt-3 text-lg font-semibold leading-snug text-text">DexUp is in private testing.</p>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          Live calls start once every grade has a proven public record. Until then, follow the track record.
        </p>
        <Button href="/results" variant="secondary" className="mt-5 w-full">See the track record</Button>
      </Card>
    );
  }
  return (
    <Card className="p-5 sm:p-6" data-testid="scanning-panel">
      <div className="flex items-center gap-2">
        <span className="h-2 w-2 rounded-full bg-accent-bright animate-pulse-dot" aria-hidden="true" />
        <p className="text-sm font-semibold text-text">Scanning… no call worth taking yet</p>
      </div>
      <p className="mt-2 text-sm leading-relaxed text-muted">
        A call appears here the moment the read is strong and the Polymarket price is still worth paying.
      </p>
      <AgreementMeter agree={read.agree} total={read.total} className="mt-5" />
      {scan ? <p className="mt-2 text-xs text-muted">Right now indicators are leaning {scan.direction}.</p> : null}
      <dl data-testid="why-no-call" className="mt-4 grid grid-cols-3 gap-2 text-center">
        <Stat label="Lean" value={read.lean ?? '—'} />
        <Stat label="Win chance" value={read.winChance !== null ? `${read.winChance}%` : '—'} />
        <Stat label="Grade now" value={read.grade ?? '—'} />
      </dl>
      <p className="mt-4 rounded-lg border border-border bg-surface-2/60 px-3 py-2.5 text-sm leading-snug text-text">{read.reason}</p>
      <p className="mt-2 text-xs text-muted">{callWindowRule(window?.kind ?? scan?.kind ?? '5m')}</p>
    </Card>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-surface-2/60 px-2 py-2">
      <dt className="text-[11px] uppercase tracking-wider text-muted">{label}</dt>
      <dd className="mt-0.5 text-sm font-semibold tabular-nums text-text">{value}</dd>
    </div>
  );
}
