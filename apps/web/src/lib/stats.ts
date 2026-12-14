import { config } from '@dexup/core';

export type ShownGrade = 'A+' | 'A' | 'B';
export const SHOWN_GRADES: readonly ShownGrade[] = ['A+', 'A', 'B'];

export interface StatRow {
  public: boolean;
  outcome: 'WIN' | 'LOSS' | 'VOID' | null;
  pnlUsd: number | null;
  grade: string;
  kind: string;
  modelVersion: string;
  publishedAt: Date;
}

export interface Bucket {
  n: number;
  wins: number;
  /** Percent, one decimal (2/3 → 66.7). */
  winRate: number;
  /** Return on the $100 stakes, percent, one decimal: only calls with a 10 s fill (pnl not null). */
  roiPct: number;
  /** Settled calls with no 10 s fill (pnl null): in the win rate, left out of ROI. */
  missingPnl: number;
}

export interface Summary {
  byGrade: Record<ShownGrade, Bucket>;
  byKind: Record<string, Bucket>;
  byModel: Record<string, Bucket>;
  all: Bucket;
}

const round1 = (x: number) => Math.round(x * 10) / 10;

export function isShownGrade(g: string): g is ShownGrade {
  return (SHOWN_GRADES as readonly string[]).includes(g);
}

/** Calls published at or before this instant are visible to everyone (free tier sees calls 15 min late). */
export function publicCutoff(now: Date): Date {
  return new Date(now.getTime() - config.freeDelaySec * 1000);
}

class Acc {
  n = 0;
  wins = 0;
  pnl = 0;
  pnlN = 0;
  add(r: StatRow) {
    this.n += 1;
    if (r.outcome === 'WIN') this.wins += 1;
    if (r.pnlUsd !== null && Number.isFinite(r.pnlUsd)) {
      this.pnl += r.pnlUsd;
      this.pnlN += 1;
    }
  }
  done(): Bucket {
    if (this.n === 0) return { n: 0, wins: 0, winRate: 0, roiPct: 0, missingPnl: 0 };
    return {
      n: this.n,
      wins: this.wins,
      winRate: round1((this.wins / this.n) * 100),
      roiPct: this.pnlN ? round1((this.pnl / (this.pnlN * config.entryStakeUsd)) * 100) : 0,
      missingPnl: this.n - this.pnlN,
    };
  }
}

/**
 * Track-record stats over public, settled (WIN/LOSS, never VOID or pending) calls of a shown grade,
 * published at least `freeDelaySec` ago. Win rate uses every WIN/LOSS; ROI uses `pnl_usd` on $100 stakes,
 * only for calls that got a 10 s fill (the engine leaves pnl_usd null otherwise).
 */
export function summarize(rows: readonly StatRow[], now = new Date()): Summary {
  const cutoff = publicCutoff(now).getTime();
  const grade = { 'A+': new Acc(), A: new Acc(), B: new Acc() } as Record<ShownGrade, Acc>;
  const kind: Record<string, Acc> = { '5m': new Acc(), '15m': new Acc() };
  const model: Record<string, Acc> = {};
  const all = new Acc();
  for (const r of rows) {
    if (!r.public || (r.outcome !== 'WIN' && r.outcome !== 'LOSS')) continue;
    if (!isShownGrade(r.grade) || r.publishedAt.getTime() > cutoff) continue;
    grade[r.grade].add(r);
    (kind[r.kind] ??= new Acc()).add(r);
    (model[r.modelVersion] ??= new Acc()).add(r);
    all.add(r);
  }
  const map = (o: Record<string, Acc>) => Object.fromEntries(Object.entries(o).map(([k, a]) => [k, a.done()]));
  return {
    byGrade: map(grade) as Record<ShownGrade, Bucket>,
    byKind: map(kind),
    byModel: map(model),
    all: all.done(),
  };
}
