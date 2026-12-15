import { describe, expect, it } from 'vitest';
import { summarize, type StatRow } from '../src/lib/stats';

const NOW = new Date('2027-01-15T12:00:00Z');
const OLD = new Date('2027-01-15T10:00:00Z');

function row(over: Partial<StatRow> = {}): StatRow {
  return {
    public: true, outcome: 'WIN', pnlUsd: 80, grade: 'A+', kind: '5m', modelVersion: 'v1', publishedAt: OLD, ...over,
  };
}

describe('summarize', () => {
  it('summarize excludes VOID and pending', () => {
    const s = summarize([row(), row({ outcome: 'VOID', pnlUsd: 0 }), row({ outcome: null, pnlUsd: null })]);
    expect(s.byGrade['A+'].n).toBe(1);
    expect(s.all.n).toBe(1);
  });

  it('winRate 2/3 = 66.7', () => {
    const s = summarize([row(), row(), row({ outcome: 'LOSS', pnlUsd: -100 })]);
    expect(s.byGrade['A+']).toMatchObject({ n: 3, wins: 2, winRate: 66.7 });
  });

  it('roi computed from pnl', () => {
    // $100 stakes: +80 +60 −100 = +40 on $300 staked → +13.3%
    const s = summarize([row({ pnlUsd: 80 }), row({ pnlUsd: 60 }), row({ outcome: 'LOSS', pnlUsd: -100 })]);
    expect(s.byGrade['A+'].roiPct).toBe(13.3);
    const loss = summarize([row({ outcome: 'LOSS', pnlUsd: -100 })]);
    expect(loss.byGrade['A+'].roiPct).toBe(-100);
  });

  it('non-public rows excluded', () => {
    const s = summarize([row(), row({ public: false }), row({ public: false, outcome: 'LOSS', pnlUsd: -100 })]);
    expect(s.all).toMatchObject({ n: 1, wins: 1, winRate: 100 });
  });

  it('no free-tier delay: a settled call counts as soon as it is settled', () => {
    const recent = new Date(NOW.getTime() - 6 * 60_000);
    const s = summarize([row(), row({ publishedAt: recent })]);
    expect(s.all.n).toBe(2);
  });

  it('groups by grade, kind and model; never-shown grades are ignored', () => {
    const s = summarize([
      row({ grade: 'A+', kind: '15m', modelVersion: 'v2' }),
      row({ grade: 'B', outcome: 'LOSS', pnlUsd: -100 }),
      row({ grade: 'C' }),
    ]);
    expect(s.byGrade['A+']).toMatchObject({ n: 1, wins: 1 });
    const byGrade = s.byGrade as Record<string, { n: number } | undefined>;
    expect(byGrade.A?.n ?? 0).toBe(0); // old A and B rows never count
    expect(byGrade.B?.n ?? 0).toBe(0);
    expect(s.byKind['15m']!.n).toBe(1);
    expect(s.byKind['5m']!.n).toBe(0);
    expect(Object.keys(s.byModel).sort()).toEqual(['v2']);
    expect(s.all.n).toBe(1);
  });

  it('empty buckets are zeros, not NaN', () => {
    const s = summarize([]);
    expect(s.byGrade['A+']).toEqual({ n: 0, wins: 0, winRate: 0, roiPct: 0, missingPnl: 0 });
  });

  it('ROI uses only calls with a 10 s fill (pnl not null); win rate still uses every WIN/LOSS', () => {
    const s = summarize([row({ pnlUsd: 80 }), row({ pnlUsd: null }), row({ outcome: 'LOSS', pnlUsd: -100 })]);
    expect(s.byGrade['A+']).toEqual({ n: 3, wins: 2, winRate: 66.7, roiPct: -10, missingPnl: 1 });
    expect(s.all.missingPnl).toBe(1);
    const none = summarize([row({ pnlUsd: null })]);
    expect(none.all).toEqual({ n: 1, wins: 1, winRate: 100, roiPct: 0, missingPnl: 1 });
  });
});
