import { config, takerFee } from '@dexup/core';
import { toResultSummary, type Bus } from './bus.ts';
import type { CalloutRow } from './db/repo.ts';
import type { MarketResult } from './polymarket/gamma.ts';

export const RESOLVE_EVERY_MS = 15_000;
/** A call still unresolved this long after its window ended is logged as a warning (once). */
export const UNRESOLVED_WARN_SEC = 30 * 60;

export interface ResolverDeps {
  /** Unresolved callouts whose window ended at or before nowSec. */
  pendingCallouts(nowSec: number): Promise<CalloutRow[]>;
  marketOutcome(slug: string): Promise<MarketResult | null>;
  /** True if this call set the outcome (write-once). */
  resolveCallout(id: string, outcome: 'WIN' | 'LOSS' | 'VOID', pnlUsd: number | null): Promise<boolean>;
  bus: Bus;
  /** Settled market result, for shadow scalps still open at window end. */
  onSettled?(row: CalloutRow, result: MarketResult): void;
  nowSec?: () => number;
  /** Poll interval; 0 disables the timer (call runOnce yourself). */
  everyMs?: number;
  log?: (msg: string) => void;
}

export interface Resolver {
  runOnce(): Promise<void>;
  stop(): void;
}

/**
 * P&L of holding $stake to settlement, bought at `entry`, with the taker fee on entry. `result`:
 * true = won ($1 a share), false = lost ($0), 'VOID' = a 50/50 resolution ($0.50 a share), the same
 * payout scalpRunner and the backtest edge sim use. Settlement itself pays no fee.
 */
export function holdPnl(entry: number, result: boolean | 'VOID', stakeUsd = config.entryStakeUsd): number {
  const shares = stakeUsd / entry;
  const cost = stakeUsd + takerFee(entry) * shares;
  const payout = result === 'VOID' ? 0.5 : result ? 1 : 0;
  return shares * payout - cost;
}

const errMsg = (err: unknown): string => (err as Error)?.message ?? String(err);

/**
 * Polls Gamma for ended, unresolved callouts. UP/DOWN → WIN/LOSS by direction (P&L at the 10 s
 * fill; NULL without one); VOID → VOID with the 50/50 payout's P&L (NULL without a fill). Gamma usually lags a few minutes, so
 * unresolved calls are simply retried; after 30 min a warning is logged once.
 */
export function startResolver(deps: ResolverDeps): Resolver {
  const nowSec = deps.nowSec ?? (() => Math.floor(Date.now() / 1000));
  const log = deps.log ?? ((m) => console.log(`[resolver] ${m}`));
  const warned = new Set<string>();
  let running = false;

  async function resolveOne(row: CalloutRow, now: number): Promise<void> {
    const result = await deps.marketOutcome(row.slug);
    if (result === null) {
      if (now - row.windowEnd >= UNRESOLVED_WARN_SEC && !warned.has(row.id)) {
        warned.add(row.id);
        log(`WARNING ${row.id} unresolved ${Math.round((now - row.windowEnd) / 60)} min after close; still retrying`);
      }
      return;
    }
    const outcome = result === 'VOID' ? 'VOID' : result === row.direction ? 'WIN' : 'LOSS';
    // P&L only from the 10 s $100 entry fill. Without one the outcome is recorded and pnl stays
    // NULL (left out of ROI), never estimated from the ask at publish.
    const entry = row.entryFill;
    const pnl = entry === null ? null : holdPnl(entry, outcome === 'VOID' ? 'VOID' : outcome === 'WIN');
    if (!(await deps.resolveCallout(row.id, outcome, pnl))) return; // already resolved elsewhere
    warned.delete(row.id);
    log(`${row.id} ${row.direction} → ${result}: ${outcome} ${pnl === null ? 'pnl n/a (no entry fill)' : `${pnl.toFixed(2)} USD`}`);
    deps.bus.publish({ t: 'result', callId: row.id, outcome, summary: toResultSummary({ ...row, outcome, pnlUsd: pnl }) });
    try {
      deps.onSettled?.(row, result);
    } catch (err) {
      log(`onSettled ${row.id}: ${errMsg(err)}`);
    }
  }

  async function runOnce(): Promise<void> {
    if (running) return;
    running = true;
    try {
      const now = nowSec();
      const rows = await deps.pendingCallouts(now);
      for (const row of rows) {
        try {
          await resolveOne(row, now);
        } catch (err) {
          log(`${row.id}: ${errMsg(err)}`);
        }
      }
    } catch (err) {
      log(`pending lookup failed: ${errMsg(err)}`);
    } finally {
      running = false;
    }
  }

  const everyMs = deps.everyMs ?? RESOLVE_EVERY_MS;
  const timer = everyMs > 0 ? setInterval(() => void runOnce(), everyMs) : null;
  return { runOnce, stop: () => timer && clearInterval(timer) };
}
