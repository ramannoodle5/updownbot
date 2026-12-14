import { type PublishedCall, type ScalpPos, type ScalpRule, config, openScalp, scalpPnl, stepScalp } from '@dexup/core';
import type { insertScalp } from './db/repo.ts';
import type { ClobBooks } from './polymarket/clob.ts';

export type ScalpRow = Parameters<typeof insertScalp>[1];

export interface ScalpRunnerDeps {
  books: Pick<ClobBooks, 'bestBid'>;
  insertScalp(row: ScalpRow): Promise<void>;
  rules?: readonly ScalpRule[];
  log?: (msg: string) => void;
}

interface Open {
  pos: ScalpPos;
  tokenId: string;
  windowEnd: number;
}

const errMsg = (err: unknown): string => (err as Error)?.message ?? String(err);

/**
 * Shadow scalps (admin-only research, §5.8): for each published call, one position per scalp
 * rule of the call's market kind, entered at the 10 s $100 fill and exited on take-profit,
 * stop-loss or time limit from the live best bid, or at settlement. Results go to the DB only;
 * nothing is ever published on the Bus.
 */
export class ScalpRunner {
  private open: Open[] = [];
  private readonly pending = new Set<Promise<void>>();
  private readonly rules: readonly ScalpRule[];
  private readonly log: (msg: string) => void;

  constructor(private readonly deps: ScalpRunnerDeps) {
    this.rules = deps.rules ?? config.scalpRules;
    this.log = deps.log ?? ((m) => console.log(`[scalps] ${m}`));
  }

  /** Opens one position per matching rule. `tokenId` is the called side's outcome token. */
  start(call: PublishedCall, entryFill: number, tokenId: string): void {
    const entrySec = call.publishedSec + config.entryDelaySec;
    for (const rule of this.rules) {
      if (rule.kind !== call.window.kind) continue;
      this.open.push({ pos: openScalp(rule, call.id, entryFill, entrySec), tokenId, windowEnd: call.window.end });
    }
  }

  /** Steps every open position with the current best bid of its token. */
  tick(nowSec: number): void {
    this.step((o) => stepScalp(o.pos, this.deps.books.bestBid(o.tokenId), nowSec, o.windowEnd, null));
  }

  /** Closes the call's remaining positions at settlement: win → $1, loss → $0, void (null) → 50¢. */
  settle(callId: string, won: boolean | null): void {
    this.step((o) => {
      if (o.pos.callId !== callId) return o.pos;
      if (won !== null) return stepScalp(o.pos, null, Math.max(o.windowEnd, o.pos.entrySec), o.windowEnd, won);
      return { ...o.pos, exit: 0.5, exitSec: o.windowEnd, reason: 'settle' };
    });
  }

  openCount(): number {
    return this.open.length;
  }

  /** Resolves once every result write started so far has settled. */
  async flush(): Promise<void> {
    while (this.pending.size) await Promise.all([...this.pending]);
  }

  private step(next: (o: Open) => ScalpPos): void {
    const still: Open[] = [];
    for (const o of this.open) {
      let pos: ScalpPos;
      try {
        pos = next(o);
      } catch (err) {
        this.log(`${o.pos.callId}/${o.pos.rule.id}: ${errMsg(err)}`);
        still.push(o);
        continue;
      }
      if (pos.exit === null) still.push({ ...o, pos });
      else this.write(pos);
    }
    this.open = still;
  }

  private write(pos: ScalpPos): void {
    const row: ScalpRow = {
      calloutId: pos.callId, ruleId: pos.rule.id, entry: pos.entry, exit: pos.exit!, reason: pos.reason!,
      pnlUsd: scalpPnl(pos),
    };
    const p = Promise.resolve().then(() => this.deps.insertScalp(row)).catch((err) => this.log(`insertScalp ${row.calloutId}/${row.ruleId}: ${errMsg(err)}`));
    this.pending.add(p);
    void p.finally(() => this.pending.delete(p));
  }
}
