import type { MarketWindow } from '@dexup/core';
import type { ScanMessage } from '../../lib/live';
import { callWindowRule, whyNoCall, type ScanRead } from '../../lib/scanReason';
import { Button, buttonClass } from '../ui/Button';
import { Card } from '../ui/Card';
import { Countdown } from '../ui/Countdown';
import { Icon } from '../ui/Icon';
import { cn } from '../../lib/cn';
import { marketLabel } from '../../lib/format';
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
 * No call for this window (yet). It shows which way the live read leans ("Leaning UP", small and
 * marked "Not a call yet", so it never looks like a call), one muted line on why there is no call,
 * the agreement bar in grey, the window rule and the next window's countdown. No grade or win chance
 * for Pro. Admins get the live read in a small collapsed box at the bottom.
 */
export function ScanningPanel({ paper, scan, window, nowSec, admin = false }: {
  paper: boolean;
  scan: ScanMessage | null;
  window?: MarketWindow | null;
  nowSec?: number;
  /** ADMIN_USER_IDS or the dev LOCAL_USER: adds the live read (lean, p, grade letter, n/31). */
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
  const kind = window?.kind ?? scan?.kind ?? '5m';
  const a = read.adminRead;
  return (
    <Card className="p-5 sm:p-6" data-testid="scanning-panel">
      <p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">{marketLabel(kind)} · this window</p>
      <div className="mt-3 flex items-start gap-3">
        <span
          className={cn(
            'mt-0.5 grid size-9 shrink-0 place-items-center rounded-full border border-dashed bg-surface-2',
            read.lean === 'UP' ? 'border-accent/50 text-accent-bright' : read.lean === 'DOWN' ? 'border-down/50 text-down' : 'border-border text-muted',
          )}
        >
          <Icon name={read.lean === 'UP' ? 'arrowUp' : read.lean === 'DOWN' ? 'arrowDown' : 'clock'} className="size-4.5" weight={2.5} />
        </span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h2 data-testid="lean" data-dir={read.lean ?? undefined} className="text-lg font-semibold leading-snug text-text">{read.headline}</h2>
            {read.lean ? (
              <span className="rounded-full border border-border px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-muted">Not a call yet</span>
            ) : null}
          </div>
          <p data-testid="no-call-reason" className="mt-1 text-sm leading-snug text-muted">{read.reason}</p>
        </div>
      </div>
      <AgreementMeter agree={read.agree} total={read.total} muted className="mt-5" />
      <p className="mt-4 text-xs text-muted">{callWindowRule(kind)}</p>
      {window ? (
        <p data-testid="next-window" className="mt-1 text-xs text-muted">
          Next window starts in <Countdown toSec={window.end} calm className="text-xs font-semibold text-text" />
        </p>
      ) : null}
      {a ? (
        <details data-testid="admin-read" className="mt-4 rounded-lg border border-border/70 px-3 py-2 text-xs text-muted">
          <summary className="cursor-pointer select-none">Admin: live read (not a call)</summary>
          <dl className="mt-2 grid grid-cols-4 gap-2 tabular-nums">
            <AdminStat label="Lean" value={a.lean} />
            <AdminStat label="p" value={a.winChance === null ? '—' : `${a.winChance}%`} />
            <AdminStat label="Grade" value={a.grade} />
            <AdminStat label="Agree" value={`${a.agree}/${a.total}`} />
          </dl>
        </details>
      ) : null}
    </Card>
  );
}

function AdminStat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[10px] uppercase tracking-wider">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
