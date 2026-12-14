/** How often old 1s bars are deleted. */
export const PRUNE_EVERY_MS = 3_600_000;
/**
 * 1s bars kept in the database: 6 hours, which is more than the runner's warm-up window (MAX_BARS =
 * 18,000 s = 5 h). The chart's longer history comes from the 1m bars, which are kept for good.
 */
export const KEEP_1S_SEC = 6 * 3600;

export interface PrunerDeps {
  /** Deletes 1s bars with t < cutoffSec. */
  prune(cutoffSec: number): Promise<void>;
  nowSec?: () => number;
  log?: (msg: string) => void;
}

const errMsg = (err: unknown): string => (err as Error)?.message ?? String(err);

/**
 * Prunes 1s bars once at start, then hourly. Failures are logged and retried at the next run;
 * a run still in flight makes the next one skip.
 */
export function startPruner(deps: PrunerDeps): { stop(): void } {
  const nowSec = deps.nowSec ?? (() => Math.floor(Date.now() / 1000));
  const log = deps.log ?? ((m: string) => console.error(`[prune] ${m}`));
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await deps.prune(nowSec() - KEEP_1S_SEC);
    } catch (err) {
      log(`prune bars_1s failed: ${errMsg(err)}`);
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
