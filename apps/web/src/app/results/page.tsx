import { EMPTY_RECORD } from '../../lib/copy';
import type { Metadata } from 'next';
import Link from 'next/link';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { GradeStats } from '../../components/GradeStats';
import { PageHeader } from '../../components/PageHeader';
import { buttonClass } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Disclaimer } from '../../components/ui/Disclaimer';
import { GradeBadge } from '../../components/ui/GradeBadge';
import { Icon } from '../../components/ui/Icon';
import { practiceView } from '../../lib/access';
import { getViewer } from '../../lib/auth';
import { cn } from '../../lib/cn';
import { publicMode } from '../../lib/env';
import { getDb } from '../../lib/db/client';
import { cents, marketLabel, pct, utc } from '../../lib/format';
import {
  listDailyHashes, listPublicCalls, publicModelVersions, publicStatRows, type DailyHash, type PublicCall,
} from '../../lib/queries/public';
import { parseResultsQuery, RESULTS_PAGE_SIZE, resultsQueryString } from '../../lib/resultsQuery';
import { summarize, type Bucket } from '../../lib/stats';

export const metadata: Metadata = {
  title: 'Track record',
  description: 'Every DexUp callout ever posted, graded on Polymarket’s real result. Filter, check and download the full record.',
};

type SP = Promise<Record<string, string | string[] | undefined>>;

export default function ResultsPage({ searchParams }: { searchParams: SP }) {
  return (
    <div className="mx-auto max-w-6xl px-5 py-14 sm:px-8 sm:py-20">
      <PageHeader eyebrow="Track record" title="Every call, on the record">
        Every callout DexUp has posted, settled on Polymarket’s own result. Nothing is removed or edited. A call appears here once its window has closed and Polymarket has settled it.
      </PageHeader>
      <Suspense fallback={<ResultsSkeleton />}>
        <Results searchParams={searchParams} />
      </Suspense>
      <Disclaimer className="mt-12" />
    </div>
  );
}

async function Results({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  await connection();
  const db = getDb();
  if (!db) {
    return (
      <Card className="mt-10 border-dashed p-6 text-sm text-muted sm:p-8">
        The record is not connected on this server yet (set <code className="text-text">DATABASE_URL</code>).
      </Card>
    );
  }
  const { filters, page } = parseResultsQuery(sp);
  const now = new Date();
  // Admins in paper mode see the practice calls (never visitors, never once PUBLIC_MODE is on).
  const practice = practiceView(await getViewer(), publicMode());
  const scope = practice ? 'practice' : 'public';
  const [list, statRows, models, hashes] = await Promise.all([
    listPublicCalls(db, filters, { page, pageSize: RESULTS_PAGE_SIZE }, now, scope),
    publicStatRows(db, now, scope),
    publicModelVersions(db, now, scope),
    listDailyHashes(db, 14),
  ]);
  const summary = summarize(statRows);
  const pages = Math.max(1, Math.ceil(list.total / RESULTS_PAGE_SIZE));
  const csvHref = `/api/results/csv${resultsQueryString(sp, { page: undefined })}`;

  return (
    <>
      {practice && (
        <Card className="mt-10 border-accent/40 bg-accent/5 p-5 text-sm leading-relaxed text-text sm:p-6">
          <p className="font-semibold">Practice results</p>
          <p className="mt-1 text-muted">
            DexUp is in practice mode, so these calls are not on the public record. Only admins see them here.
            Visitors see the public record, which starts when DexUp goes live.
          </p>
        </Card>
      )}
      <section className="mt-12" aria-labelledby="alltime-heading">
        <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="alltime-heading" className="text-sm font-semibold uppercase tracking-wider text-muted">All-time stats</h2>
          <p className="text-xs text-muted">{practice ? 'Every practice call so far.' : 'Every public call ever posted.'} The filters below change the list, not these numbers.</p>
        </div>
        <GradeStats summary={summary} />
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <Breakdown title="By market" rows={Object.entries(summary.byKind).map(([k, b]) => [marketLabel(k), b])} />
          <Breakdown title="By model version" rows={Object.entries(summary.byModel).map(([k, b]) => [k, b])} />
        </div>
      </section>

      <section className="mt-14" aria-labelledby="calls-heading">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <h2 id="calls-heading" className="text-2xl font-bold tracking-tight text-text">All calls</h2>
          {/* The CSV is the public record only, so it is not offered in the practice view. */}
          {!practice && (
            <a href={csvHref} className={buttonClass('secondary', 'sm')} download>
              <svg viewBox="0 0 20 20" className="size-4" aria-hidden="true"><path d="M10 3v9m0 0-3.5-3.5M10 12l3.5-3.5M4 15.5h12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
              Download CSV
            </a>
          )}
        </div>
        <Filters sp={sp} models={models} />
        <CallsTable rows={list.rows} filtered={Object.values(filters).some((v) => v !== undefined)} />
        <Pagination sp={sp} page={page} pages={pages} total={list.total} />
      </section>

      <section className="mt-14" aria-labelledby="fp-heading">
        <h2 id="fp-heading" className="text-2xl font-bold tracking-tight text-text">Daily fingerprints</h2>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
          At the end of each day, all of that day’s calls are hashed into a chain and published on GitHub. If a single
          call were changed later, its fingerprint would no longer match.
        </p>
        <Fingerprints hashes={hashes} />
      </section>
    </>
  );
}

function Breakdown({ title, rows }: { title: string; rows: [string, Bucket][] }) {
  return (
    <Card className="p-5">
      <h3 className="text-sm font-semibold text-text">{title}</h3>
      <table className="mt-3 w-full text-sm">
        <thead className="text-left text-xs text-muted">
          <tr><th className="pb-2 font-medium">&nbsp;</th><th className="pb-2 text-right font-medium">Calls</th><th className="pb-2 text-right font-medium">Won</th></tr>
        </thead>
        <tbody className="tabular-nums">
          {rows.length ? rows.map(([k, b]) => (
            <tr key={k} className="border-t border-border/60">
              <td className="py-2 text-text">{k}</td>
              <td className="py-2 text-right text-muted">{b.n}</td>
              <td className="py-2 text-right text-text">{b.n ? `${b.winRate.toFixed(1)}%` : '—'}</td>
            </tr>
          )) : <tr><td colSpan={3} className="py-2 text-muted">No settled calls yet.</td></tr>}
        </tbody>
      </table>
    </Card>
  );
}

const selectCls = 'h-10 rounded-lg border border-border bg-bg/60 px-3 text-sm text-text focus:border-accent focus:outline-none';

function Filters({ sp, models }: { sp: Record<string, string | string[] | undefined>; models: string[] }) {
  const v = (k: string) => (typeof sp[k] === 'string' ? (sp[k] as string) : '');
  return (
    <form method="get" action="/results" className="mt-5 grid grid-cols-2 gap-3 rounded-2xl border border-border bg-surface/60 p-4 sm:grid-cols-3 lg:grid-cols-6">
      <label className="flex flex-col gap-1 text-xs text-muted">Market
        <select name="market" defaultValue={v('market')} className={selectCls}>
          <option value="">All</option><option value="5m">BTC 5m</option><option value="15m">BTC 15m</option>
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs text-muted">Grade
        <select name="grade" defaultValue={v('grade')} className={selectCls}>
          <option value="">All</option><option value="A+">A+</option>
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs text-muted">Model
        <select name="model" defaultValue={v('model')} className={selectCls}>
          <option value="">All</option>
          {models.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs text-muted">From
        <input type="date" name="from" defaultValue={v('from')} className={selectCls} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-muted">To
        <input type="date" name="to" defaultValue={v('to')} className={selectCls} />
      </label>
      <div className="col-span-2 flex items-end gap-2 sm:col-span-1">
        <button type="submit" className={buttonClass('primary', 'sm', 'h-10 flex-1')}>Apply</button>
        <Link href="/results" className={buttonClass('ghost', 'sm', 'h-10')}>Reset</Link>
      </div>
    </form>
  );
}

function Outcome({ c }: { c: PublicCall }) {
  if (c.outcome === 'WIN') return <span className="inline-flex items-center gap-1 font-semibold text-accent-bright"><Icon name="check" />Won</span>;
  if (c.outcome === 'LOSS') return <span className="inline-flex items-center gap-1 font-semibold text-down"><Icon name="x" />Lost</span>;
  if (c.outcome === 'VOID') return <span className="text-muted">Void</span>;
  return <span className="text-muted">Pending</span>;
}

function CallsTable({ rows, filtered }: { rows: PublicCall[]; filtered: boolean }) {
  if (!rows.length) {
    return <Card className="mt-4 border-dashed p-6 text-sm text-muted">{filtered ? 'No calls match these filters yet.' : EMPTY_RECORD}</Card>;
  }
  const th = 'px-3 py-3 text-left text-xs font-medium uppercase tracking-wider text-muted whitespace-nowrap';
  const td = 'px-3 py-3 whitespace-nowrap';
  return (
    <div className="mt-4 overflow-x-auto rounded-2xl border border-border bg-surface/60">
      <table className="w-full min-w-[820px] text-sm">
        <thead className="border-b border-border">
          <tr>
            <th className={th}>Time (UTC)</th><th className={th}>Market</th><th className={th}>Call</th><th className={th}>Grade</th>
            <th className={cn(th, 'text-right')}>Win chance</th><th className={cn(th, 'text-right')}>Worth it to</th>
            <th className={cn(th, 'text-right')}>Entry (10 s)</th><th className={th}>Result</th>
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {rows.map((c) => (
            <tr key={c.id} className="group border-t border-border/50 hover:bg-surface-2/60">
              <td className={td}>
                <Link href={`/results/${c.id}`} className="text-text group-hover:text-accent-bright">{utc(c.publishedAt).replace(' UTC', '')}</Link>
              </td>
              <td className={cn(td, 'text-muted')}>{marketLabel(c.kind)}</td>
              <td className={td}>
                <span className={cn('inline-flex items-center gap-1 font-semibold', c.direction === 'UP' ? 'text-accent-bright' : 'text-down')}>
                  <Icon name={c.direction === 'UP' ? 'arrowUp' : 'arrowDown'} />{c.direction}
                </span>
              </td>
              <td className={td}><GradeBadge grade={c.grade} size="sm" /></td>
              <td className={cn(td, 'text-right text-text')}>{pct(c.p)}</td>
              <td className={cn(td, 'text-right text-muted')}>{cents(c.maxPrice)}</td>
              <td className={cn(td, 'text-right', c.entryFill === null ? 'text-muted' : 'text-text')}>{cents(c.entryFill)}</td>
              <td className={td}><Outcome c={c} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Pagination({ sp, page, pages, total }: { sp: Record<string, string | string[] | undefined>; page: number; pages: number; total: number }) {
  const href = (p: number) => `/results${resultsQueryString(sp, { page: p > 1 ? String(p) : undefined })}`;
  const linkCls = (disabled: boolean) => buttonClass('secondary', 'sm', disabled ? 'pointer-events-none opacity-40' : undefined);
  return (
    <nav className="mt-4 flex items-center justify-between gap-3 text-sm text-muted" aria-label="Pages">
      <span className="tabular-nums">{total} call{total === 1 ? '' : 's'} · page {Math.min(page, pages)} of {pages}</span>
      <div className="flex gap-2">
        <Link href={href(page - 1)} className={linkCls(page <= 1)} aria-disabled={page <= 1}><Icon name="chevronLeft" className="size-3.5" />Newer</Link>
        <Link href={href(page + 1)} className={linkCls(page >= pages)} aria-disabled={page >= pages}>Older<Icon name="chevronRight" className="size-3.5" /></Link>
      </div>
    </nav>
  );
}

function Fingerprints({ hashes }: { hashes: DailyHash[] }) {
  if (!hashes.length) return <Card className="mt-4 border-dashed p-6 text-sm text-muted">The first fingerprint is published at the end of the first live day.</Card>;
  return (
    <ul className="mt-4 divide-y divide-border/60 rounded-2xl border border-border bg-surface/60">
      {hashes.map((h) => (
        <li key={h.day} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 px-4 py-3 text-sm">
          <span className="tabular-nums font-medium text-text">{h.day}</span>
          <span className="tabular-nums text-muted">{h.count} calls</span>
          <code className="min-w-0 flex-1 truncate font-mono text-xs text-muted" title={h.hash}>{h.hash}</code>
          {h.githubUrl ? (
            <a href={h.githubUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-accent-bright hover:underline">GitHub<Icon name="externalLink" className="size-3.5" /></a>
          ) : <span className="text-xs text-muted">publishing…</span>}
        </li>
      ))}
    </ul>
  );
}

function ResultsSkeleton() {
  return (
    <div className="mt-12 space-y-4">
      <div className="grid gap-4 sm:grid-cols-3">{[0, 1, 2].map((i) => <Card key={i} className="h-40 animate-pulse" />)}</div>
      <Card className="h-96 animate-pulse" />
    </div>
  );
}
