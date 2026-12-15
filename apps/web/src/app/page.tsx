import Link from 'next/link';
import { connection } from 'next/server';
import { Suspense, type ReactNode } from 'react';
import { CalloutCard } from '../components/CalloutCard';
import { Faq } from '../components/Faq';
import { GradeStats } from '../components/GradeStats';
import { HeroChart } from '../components/HeroChart';
import { PlanCards } from '../components/PlanCards';
import { RecentCalls } from '../components/RecentCalls';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Icon } from '../components/ui/Icon';
import { Disclaimer } from '../components/ui/Disclaimer';
import { Stat } from '../components/ui/Stat';
import { burstLevel } from '@dexup/core';
import { publicStatRows, recentPublicCalls } from '../lib/queries/public';
import { recentBars } from '../lib/queries/market';
import { getDb } from '../lib/db/client';
import { foundingOffered, getPlanPrices } from '../lib/payments/planPrices';
import { summarize } from '../lib/stats';

export default async function Home() {
  const prices = await getPlanPrices();
  return (
    <>
      <Hero />
      <Section id="record" eyebrow="The record" title="Every call, graded on the real result">
        <p className="max-w-2xl text-muted">
          First, what the 2.5× setting did on past windows. Below it, the public record: every call DexUp has posted,
          settled on Polymarket’s own result. Nothing is removed or edited.
        </p>
        <BurstHeadline />
        <div className="mt-8">
          <Suspense fallback={<StatsSkeleton />}>
            <HeadlineStats />
          </Suspense>
        </div>
        <Link href="/results" className="mt-6 inline-flex items-center gap-1 text-sm font-semibold text-accent-bright hover:underline">
          See every call <Icon name="arrowRight" className="size-3.5" />
        </Link>
      </Section>

      <Section id="how" eyebrow="How it works" title="Three steps, every few seconds">
        <ol className="grid gap-5 md:grid-cols-3">
          {STEPS.map((s, i) => (
            <li key={s.title}>
              <Card className="h-full p-6">
                <span className="inline-flex size-9 items-center justify-center rounded-lg border border-border bg-surface-2 text-sm font-bold text-accent-bright tabular-nums">
                  {i + 1}
                </span>
                <h3 className="mt-5 text-lg font-semibold text-text">{s.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted">{s.body}</p>
              </Card>
            </li>
          ))}
        </ol>
      </Section>

      <Section id="read" eyebrow="Reading a call" title="Four things, at a glance">
        <div className="grid items-center gap-10 lg:grid-cols-[1fr_380px]">
          <dl className="grid gap-6 sm:grid-cols-2">
            {READ.map((r) => (
              <div key={r.term}>
                <dt className="text-sm font-semibold text-text">{r.term}</dt>
                <dd className="mt-1.5 text-sm leading-relaxed text-muted">{r.body}</dd>
              </div>
            ))}
          </dl>
          <CalloutCard
            market="BTC 5m · example"
            dir="UP"
            grade="A"
            winChance={0.67}
            worthUpTo={0.6}
            polyNow={0.52}
            agree={24}
            total={31}
            reasons={['Buyers outpacing sellers on every exchange', 'Price holding above its average', 'Momentum turning up']}
            timeLeft="03:12"
            tag={<Badge>Example</Badge>}
          />
        </div>
      </Section>

      <Section id="pricing" eyebrow="Pricing" title="One plan. Every call, live.">
        <PlanCards prices={prices} teaser founding={foundingOffered()} />
      </Section>

      <Section id="faq" eyebrow="Questions" title="Plain answers">
        <Faq items={FAQ} />
      </Section>

      <div className="mx-auto max-w-6xl px-5 pb-4 sm:px-8">
        <Card className="p-5 sm:p-6">
          <Disclaimer className="text-sm" />
        </Card>
      </div>
    </>
  );
}

function Hero() {
  return (
    <section className="relative overflow-hidden">
      <div className="bg-grid pointer-events-none absolute inset-0 opacity-30 [mask-image:radial-gradient(ellipse_at_top,black_30%,transparent_70%)]" />
      <div className="relative mx-auto grid max-w-6xl items-center gap-12 px-5 pb-16 pt-14 sm:px-8 sm:pt-20 lg:grid-cols-[1.05fr_1fr] lg:pb-24">
        <div>
          <Badge tone="accent" className="px-3 py-1">
            <span className="size-1.5 rounded-full bg-accent-bright animate-pulse-dot" aria-hidden="true" />
            Polymarket · Bitcoin 5-min &amp; 15-min markets
          </Badge>
          <h1 className="mt-6 text-4xl font-bold leading-[1.05] tracking-tight text-text sm:text-6xl">
            BTC Up/Down callouts for Polymarket,{' '}
            <span className="text-gradient">A+ calls only</span>
          </h1>
          <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted">
            DexUp watches real buying and selling across the biggest Bitcoin exchanges, calls only its strongest setups, and only
            posts it when Polymarket’s price is worth paying.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Button href="/results" size="lg" variant="secondary">See the track record</Button>
            <Button href="/pricing" size="lg">Get DexUp Pro</Button>
          </div>
          <p className="mt-6 text-sm text-muted">
            One call per market window, never switched. Every call is on the public record.
          </p>
        </div>
        <Card className="glow-soft overflow-hidden">
          <div className="flex items-center justify-between border-b border-border/70 px-5 py-3.5">
            <div className="flex items-center gap-2 text-sm font-semibold text-text">
              <span className="size-2 rounded-full bg-accent-bright animate-pulse-dot" aria-hidden="true" />
              BTC · last hour
            </div>
            <span className="text-xs text-muted">Settled calls only. Live calls are for Pro</span>
          </div>
          <Suspense fallback={<div className="aspect-[640/240] w-full animate-pulse bg-surface-2/40" />}>
            <HeroLive />
          </Suspense>
        </Card>
      </div>
    </section>
  );
}

async function HeroLive() {
  await connection();
  const db = getDb();
  // A dynamic server render (after connection()), once per request: reading the clock here is intended.
  // eslint-disable-next-line react-hooks/purity
  const nowSec = Math.floor(Date.now() / 1000);
  const [bars, calls] = db
    ? await Promise.all([recentBars(db, nowSec).catch(() => []), recentPublicCalls(db, 8).catch(() => [])])
    : [[], []];
  return (
    <>
      <HeroChart bars={bars} calls={calls} />
      <div className="border-t border-border/70 px-5 py-4">
        <p className="mb-2.5 text-xs font-medium uppercase tracking-wider text-muted">Latest settled calls</p>
        <RecentCalls calls={calls} />
      </div>
    </>
  );
}

/** The 2.5x burst setting's tested numbers (the app's slider goes from 1x to 2.5x). */
const SHOWCASE_BURST = 2.5;

function BurstHeadline() {
  const l = burstLevel(SHOWCASE_BURST);
  return (
    <Card data-testid="burst-headline" className="mt-8 p-6 sm:p-8">
      <p className="text-sm font-semibold text-text">5-min calls at the {SHOWCASE_BURST}× burst setting</p>
      <div className="mt-5 grid gap-6 sm:grid-cols-3">
        <Stat label="Won" value={`${(l.winRate * 100).toFixed(1)}%`} />
        <Stat label="Calls a day" value={`~${Math.round(l.callsPerDay)}`} />
        <Stat label="Profit per $1" value={`+${Math.round(l.profit * 100)}%`} hint="bought at the real price, held to the close" />
      </div>
      <p className="mt-5 text-xs leading-relaxed text-muted">
        Tested on past windows (Dec 7–13, 2026) against Polymarket’s own results, not live calls. In the app you set the
        burst yourself, from 1× to {SHOWCASE_BURST}×: a smaller burst means more calls and a lower win rate.
      </p>
    </Card>
  );
}

async function HeadlineStats() {
  await connection();
  const db = getDb();
  const summary = summarize(db ? await publicStatRows(db) : []);
  if (summary.all.n === 0) {
    return (
      <Card className="border-dashed p-6 text-sm leading-relaxed text-muted sm:p-8">
        The public record starts when DexUp goes live. Every call will be listed, wins and losses alike, with its
        result taken from Polymarket.
      </Card>
    );
  }
  return <GradeStats summary={summary} compact />;
}

function StatsSkeleton() {
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      {[0, 1, 2].map((i) => <Card key={i} className="h-40 animate-pulse" />)}
    </div>
  );
}

function Section({ id, eyebrow, title, children }: { id: string; eyebrow: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="mx-auto max-w-6xl scroll-mt-20 px-5 py-14 sm:px-8 sm:py-20">
      <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent-bright">{eyebrow}</p>
      <h2 className="mb-8 mt-3 text-3xl font-bold tracking-tight text-text sm:text-4xl">{title}</h2>
      {children}
    </section>
  );
}

const STEPS = [
  {
    title: 'Reads the real flow',
    body: 'The bot watches who is buying and who is selling Bitcoin, second by second, on Binance, Coinbase and Bybit, and scores 31 signals in all.',
  },
  {
    title: 'Grades the call',
    body: 'It turns those signals into a win chance and a grade: A+, A or B. Each grade stands for a win rate measured on past windows.',
  },
  {
    title: 'Posts only if it’s worth it',
    body: 'A good call at a bad price still loses money. DexUp only posts when Polymarket’s price is well below the win chance.',
  },
];

const READ: { term: string; body: ReactNode }[] = [
  {
    term: 'Which way',
    body: (
      <>
        UP (<Icon name="arrowUp" label="up arrow" className="text-accent-bright" />) means Bitcoin ends the window at or above
        the price to beat. DOWN (<Icon name="arrowDown" label="down arrow" className="text-down" />) means below.
      </>
    ),
  },
  { term: 'How strong', body: 'The grade and win chance. A+ is the strongest; B is the lightest call we still post.' },
  { term: 'The most to pay', body: '“Worth it up to” is the highest Polymarket price at which the call still makes sense. Above it, skip.' },
  { term: 'Time left', body: 'The countdown to the end of the window. The result is settled by Polymarket after it closes.' },
];

const FAQ = [
  {
    q: 'What do UP and DOWN mean?',
    a: 'Each Polymarket market asks one question: will Bitcoin be higher at the end of this 5- or 15-minute window than at the start? UP means yes, DOWN means no. You buy the side you agree with; a winning share pays $1.',
  },
  {
    q: 'What is the “price to beat”?',
    a: 'It is Bitcoin’s price at the start of the window (a one-minute average, as Polymarket uses). If the final price is equal or higher, UP wins. Otherwise DOWN wins.',
  },
  {
    q: 'Why are some windows skipped?',
    a: 'DexUp only posts when the read is strong enough and the price is low enough to be worth paying. It also stays quiet when exchange data is delayed or Polymarket prices cannot be read. No call is better than a bad one.',
  },
  {
    q: 'Why only A+ calls?',
    a: 'On 5-min markets a call is a sharp one-minute move at 0:30 into the window, and you choose how sharp with the burst slider: 1× gives about 90 calls a day that won 74% on past windows, 2.5× about 7 a day that won 92%. On 15-min markets it is a very sure read in the first minute, which won 76%. The track record shows how they are really doing.',
  },
  {
    q: 'Will a call ever switch sides?',
    a: 'No. There is one call per window and it is never flipped. A 5-min call can say SELL early if Bitcoin turns hard against it; otherwise it holds to the window’s close.',
  },
  {
    q: 'Does DexUp trade for me?',
    a: 'No. DexUp only publishes callouts. You decide whether to act, on your own Polymarket account, where that is legal for you.',
  },
  {
    q: 'How much does it cost?',
    a: 'DexUp Pro is a paid subscription, monthly or yearly; the current prices are on the pricing page. Live calls are for members only, and every settled call stays on the public track record so you can judge it first.',
  },
];
