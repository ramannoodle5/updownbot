/** How often old 1s bars are deleted. */
export const PRUNE_EVERY_MS = 3_600_000;
/**
 * 1s bars kept in the database: 6 hours, which is more than the runner's warm-up window (MAX_BARS =
 * 18,000 s = 5 h). The chart's longer history comes from the 1m bars.
 */
export const KEEP_1S_SEC = 6 * 3600;
/**
 * 1m bars kept: 25 hours, the chart's 24 h plus the hour the backfill re-checks (it also covers the
 * runner's 5 h 1m warm-up). Only price bars are pruned: callouts, events, results, scalps, hidden
 * signals and daily hashes are the permanent record and are never deleted.
 */
export const KEEP_1M_SEC = 25 * 3600;

export interface PrunerDeps {
  /** Deletes 1s bars with t < cutoffSec. */
  prune(cutoffSec: number): Promise<void>;
  /** Deletes 1m bars with t < cutoffSec. */
  prune1m?(cutoffSec: number): Promise<void>;
  nowSec?: () => number;
  log?: (msg: string) => void;
}

const errMsg = (err: unknown): string => (err as Error)?.message ?? String(err);

/**
 * Prunes 1s (and 1m) bars once at start, then hourly. Failures are logged and retried at the next run;
 * a run still in flight makes the next one skip.
 */
export function startPruner(deps: PrunerDeps): { stop(): void } {
  const nowSec = deps.nowSec ?? (() => Math.floor(Date.now() / 1000));
  const log = deps.log ?? ((m: string) => console.error(`[prune] ${m}`));
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    const now = nowSec();
    try {
      await deps.prune(now - KEEP_1S_SEC);
    } catch (err) {
      log(`prune bars_1s failed: ${errMsg(err)}`);
    }
    try {
      await deps.prune1m?.(now - KEEP_1M_SEC);
    } catch (err) {
      log(`prune bars_1m failed: ${errMsg(err)}`);
    } finally {
      running = false;
    }
  };
  const first = setTimeout(() => void run(), 0);
  const timer = setInterval(() => void run(), PRUNE_EVERY_MS);
  return {
    stop() {
      clearTimeout(first);
      clearInterval(timer);
    },
  };
}
