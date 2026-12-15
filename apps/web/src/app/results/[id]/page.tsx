import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { cache, Suspense, type ReactNode } from 'react';
import { Badge } from '../../../components/ui/Badge';
import { buttonClass } from '../../../components/ui/Button';
import { Card } from '../../../components/ui/Card';
import { DirectionPill } from '../../../components/ui/DirectionPill';
import { Disclaimer } from '../../../components/ui/Disclaimer';
import { GradeBadge } from '../../../components/ui/GradeBadge';
import { Icon } from '../../../components/ui/Icon';
import { cardText } from '../../../lib/card';
import { getPublicCall, type PublicCall } from '../../../lib/queries/public';
import { practiceView } from '../../../lib/access';
import { getViewer } from '../../../lib/auth';
import { getDb } from '../../../lib/db/client';
import { publicMode } from '../../../lib/env';
import { cents, marketLabel, pct, polymarketUrl, utc } from '../../../lib/format';
import { siteUrl } from '../../../lib/site';

type Props = { params: Promise<{ id: string }> };

const usd = (v: number) => `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** A call on the public record, or (admins in paper mode only) a practice call. */
const load = cache(async (id: string): Promise<{ call: PublicCall; practice: boolean } | null> => {
  await connection();
  const db = getDb();
  if (!db) return null;
  const pub = await getPublicCall(db, id);
  if (pub) return { call: pub, practice: false };
  if (!practiceView(await getViewer(), publicMode())) return null;
  const prac = await getPublicCall(db, id, new Date(), 'practice');
  return prac ? { call: prac, practice: true } : null;
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const found = await load(id);
  if (!found) return { title: 'Call not found' };
  // A practice call is never shared or indexed.
  if (found.practice) return { title: 'Practice call', robots: { index: false, follow: false } };
  const { call } = found;
  const t = cardText(call);
  const title = `${t.headline}: ${t.outcome}`;
  const description = `${t.result}. ${t.time}. Every DexUp call is on the public record.`;
  const settled = call.outcome !== null;
  const image = { url: `/api/card/${call.id}`, width: 1200, height: 675, alt: `${t.headline}, ${t.result}` };
  return {
    title,
    description,
    alternates: { canonical: `/results/${call.id}` },
    openGraph: { title, description, type: 'article', url: `/results/${call.id}`, ...(settled ? { images: [image] } : {}) },
    twitter: { card: settled ? 'summary_large_image' : 'summary', title, description, ...(settled ? { images: [image.url] } : {}) },
  };
}

export default function CallPage({ params }: Props) {
  return (
    <div className="mx-auto max-w-4xl px-5 py-12 sm:px-8 sm:py-16">
      <Link href="/results" className="inline-flex items-center gap-1 text-sm text-muted hover:text-text"><Icon name="chevronLeft" className="size-3.5" />Track record</Link>
      <Suspense fallback={<Card className="mt-6 h-96 animate-pulse" />}>
        <CallDetail params={params} />
      </Suspense>
      <Disclaimer className="mt-10" />
    </div>
  );
}

function Fact({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="rounded-xl border border-border/70 bg-bg/40 p-4">
      <dt className="text-xs uppercase tracking-wider text-muted">{label}</dt>
      <dd className="mt-1.5 tabular-nums text-lg font-semibold text-text">{value}</dd>
      {hint ? <p className="mt-1 text-xs text-muted">{hint}</p> : null}
    </div>
  );
}

async function CallDetail({ params }: Props) {
  const { id } = await params;
  const found = await load(id);
  if (!found) notFound();
  const { call, practice } = found;
  const t = cardText(call);
  const settled = call.outcome !== null;
  const win = call.outcome === 'WIN';
  const shareText = `${t.headline}: ${t.result}`;
  const shareUrl = `${siteUrl()}/results/${call.id}`;
  const intent = `https://x.com/intent/post?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(shareUrl)}`;

  return (
    <Card glow={win} className="mt-6 p-6 sm:p-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm font-semibold uppercase tracking-[0.14em] text-muted">{marketLabel(call.kind)}</span>
          <DirectionPill dir={call.direction} size="lg" />
          <GradeBadge grade={call.grade} size="lg" />
        </div>
        <Badge tone={win ? 'accent' : call.outcome === 'LOSS' ? 'down' : 'neutral'} className="inline-flex items-center gap-1.5 px-3 py-1 text-sm">
          {call.outcome === 'WIN' ? <><Icon name="check" />Won</> : call.outcome === 'LOSS' ? <><Icon name="x" />Lost</> : call.outcome === 'VOID' ? 'Void (paid 50¢ a share)' : 'Waiting for result'}
        </Badge>
      </div>
      <p className="mt-4 text-sm text-muted">Posted {utc(call.publishedAt)} · window {utc(call.windowStart * 1000).slice(11)}–{utc(call.windowEnd * 1000).slice(11)}</p>

      <dl className="mt-8 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Fact label="Win chance" value={pct(call.p)} />
        <Fact label="Worth it up to" value={cents(call.maxPrice)} />
        <Fact label="Entry price" value={cents(call.entryFill ?? call.askAtPublish)} hint={call.entryFill === null ? 'price when posted' : 'average price 10 s after posting'} />
        <Fact label="Indicators agreeing" value={pct(call.agree)} />
        <Fact
          label="Price to beat"
          value={usd(call.officialPriceToBeat ?? call.priceToBeat)}
          hint={call.officialPriceToBeat !== null ? 'Polymarket’s official number' : 'our estimate (Polymarket’s not recorded)'}
        />
        <Fact
          label="Final price"
          value={call.finalPrice !== null ? usd(call.finalPrice) : '—'}
          hint={call.finalPrice !== null ? 'Polymarket’s official number' : 'not recorded'}
        />
        <Fact label="Model" value={call.modelVersion} />
        <Fact label="Call id" value={<span className="font-mono text-sm">{call.id}</span>} />
      </dl>

      {call.reasons.length ? (
        <div className="mt-8">
          <h2 className="text-sm font-semibold text-text">Why the bot made this call</h2>
          <ul className="mt-3 space-y-1.5 text-sm text-text/90">
            {call.reasons.slice(0, 5).map((r) => <li key={r} className="flex gap-2"><Icon name="chevronRight" className="mt-0.5 text-accent-bright" />{r}</li>)}
          </ul>
        </div>
      ) : null}

      <div className="mt-8 flex flex-wrap gap-3 border-t border-border/70 pt-6">
        {practice ? (
          <p className="w-full text-sm text-muted">Practice call: not on the public record, so it can’t be shared. Only admins see it.</p>
        ) : null}
        {settled && !practice ? (
          <>
            <a href={intent} target="_blank" rel="noopener noreferrer" className={buttonClass('primary')}>Share on X</a>
            <a href={`/api/card/${call.id}`} target="_blank" rel="noopener" className={buttonClass('secondary')}>Open share image</a>
          </>
        ) : null}
        <a href={polymarketUrl(call.slug)} target="_blank" rel="noopener noreferrer" className={buttonClass('ghost')}>View market on Polymarket</a>
      </div>
    </Card>
  );
}
