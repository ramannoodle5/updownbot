import type { ScanMessage } from '../../lib/live';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { AgreementMeter } from './AgreementMeter';

/** Before the gateway states the plan: neither a live call nor an upgrade prompt. */
export function ConnectingPanel() {
  return (
    <Card className="p-5 sm:p-6" data-testid="connecting-panel">
      <p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">Live call</p>
      <p className="mt-3 text-lg font-semibold text-text">Connecting…</p>
      <p className="mt-2 text-sm text-muted">Checking your plan and loading the live feed.</p>
    </Card>
  );
}

export const FREE_PROMPT = 'Live calls are for Pro. Free shows every call 15 minutes later.';

/**
 * No active call. Pro: "Scanning…" with a live agreement meter, so the screen never looks dead.
 * Free: an upgrade prompt where the call would be (never a blurred real call).
 */
export function ScanningPanel({ entitled, paper, scan }: { entitled: boolean; paper: boolean; scan: ScanMessage | null }) {
  if (!entitled) {
    return (
      <Card className="p-5 sm:p-6" data-testid="upgrade-panel">
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">Live call</p>
        <p className="mt-3 text-lg font-semibold leading-snug text-text">{FREE_PROMPT}</p>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          Past calls show on the chart with their grade and ✅ or ❌ once they are 15 minutes old.
        </p>
        <Button href="/pricing" className="mt-5 w-full">Go Pro for live calls</Button>
      </Card>
    );
  }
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
      <AgreementMeter agree={scan?.agree ?? 0} total={scan?.total ?? 31} className="mt-5" />
      <p className="mt-2 text-xs text-muted">
        {scan ? <>Right now indicators are leaning {scan.direction}.</> : 'Waiting for live data…'}
      </p>
    </Card>
  );
}
