import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense, type ReactNode } from 'react';
import { PageHeader } from '../../components/PageHeader';
import { SetupNotice } from '../../components/SetupNotice';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { calibration, holdVsScalp } from '../../lib/admin';
import { getViewer } from '../../lib/auth';
import { cn } from '../../lib/cn';
import { getDb } from '../../lib/db/client';
import { publicMode } from '../../lib/env';
import { marketLabel, pct, usd, utc } from '../../lib/format';
import { GATE_MIN_CALLS, gateStatus } from '../../lib/gate';
import {
  allCallsForAdmin, allScalps, getFeedHealth, getKillSwitch, lastHidden, latestModelVersions,
} from '../../lib/queries/admin';
import { KillSwitch } from './KillSwitch';

export const metadata: Metadata = { title: 'Admin', robots: { index: false, follow: false } };

/** A feed is "stale" if its last message is older than this. */
const STALE_MS = 30_000;

export default function AdminPage() {
  return (
    <div className="mx-auto max-w-6xl px-5 py-14 sm:px-8 sm:py-20">
      <PageHeader eyebrow="Admin" title="Engine room" />
      <Suspense fallback={<Card className="mt-10 h-96 animate-pulse" />}>
        <Admin />
      </Suspense>
    </div>
  );
}

async function Admin() {
  const viewer = await getViewer();
  if (!viewer.configured) return <div className="mt-10"><SetupNotice /></div>;
  if (!viewer.userId) redirect('/login?next=/admin');
  if (!viewer.isAdmin) notFound();
  await connection();
  const db = getDb();
  if (!db) return <Card className="mt-10 border-dashed p-6 text-sm text-muted">Set <code>DATABASE_URL</code> to see the engine.</Card>;

  const [calls, scalps, hidden, kill, feeds, models] = await Promise.all([
    allCallsForAdmin(db), allScalps(db), lastHidden(db, 100), getKillSwitch(db), getFeedHealth(db), latestModelVersions(db),
  ]);
  const gate = gateStatus(calls);
  const cal = calibration(calls);
  const hvs = holdVsScalp(calls, scalps);
  const live = publicMode();
  const allPass = Object.values(gate).every((g) => g.pass);
  const now = Date.now();

  return (
    <div className="mt-10 flex flex-col gap-6">
      <div className="grid gap-4 md:grid-cols-3">
        <Section title="Kill switch">
          <p className="mb-4 text-sm text-muted">
            {kill ? <span className="font-semibold text-down">ON: no new callouts are posted.</span> : 'Off: the engine posts normally.'}
          </p>
          <KillSwitch on={kill} />
        </Section>
        <Section title="Feeds">
          {Object.keys(feeds).length ? (
            <ul className="space-y-2 text-sm tabular-nums">
              {Object.entries(feeds).map(([venue, at]) => {
                const ok = at !== null && now - at < STALE_MS;
                return (
                  <li key={venue} className="flex items-center justify-between gap-3">
                    <span className="flex items-center gap-2 text-text">
                      <span className={cn('size-2 rounded-full', ok ? 'bg-accent-bright animate-pulse-dot' : 'bg-down')} aria-hidden="true" />
                      {venue}
                    </span>
                    <span className={ok ? 'text-muted' : 'text-down'}>{at === null ? 'no data' : `${Math.round((now - at) / 1000)} s ago`}</span>
                  </li>
                );
              })}
            </ul>
          ) : <p className="text-sm text-muted">The engine has not reported feed health yet.</p>}
        </Section>
        <Section title="Model versions">
          {Object.keys(models).length ? (
            <ul className="space-y-2 text-sm">
              {Object.entries(models).map(([k, v]) => (
                <li key={k} className="flex justify-between"><span className="text-muted">{marketLabel(k)}</span><span className="font-mono text-text">{v}</span></li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted">No calls yet.</p>}
        </Section>
      </div>

      <Section
        title="Launch gate"
        aside={
          <div className="flex flex-wrap gap-2">
            <Badge tone={allPass ? 'accent' : 'neutral'}>{allPass ? 'All grades pass' : 'Not ready'}</Badge>
            <Badge tone={live ? 'accent' : 'neutral'}>PUBLIC_MODE {live ? 'on' : 'off'}</Badge>
          </div>
        }
      >
        <p className="mb-4 text-sm text-muted">
          Each grade needs ≥ {GATE_MIN_CALLS} settled calls (paper calls count), a 90% Wilson interval that overlaps its band, and positive ROI.
          {live && !allPass && <span className="font-semibold text-down"> PUBLIC_MODE is on but the gate does not pass.</span>}
        </p>
        <Table head={['Grade', 'Calls', 'Won', '90% interval', 'Band', 'ROI', 'Gate']}>
          {Object.entries(gate).map(([g, s]) => (
            <tr key={g} className="border-t border-border/50">
              <Td className="font-semibold text-text">{g}</Td>
              <Td>{s.n}<span className="text-muted"> / {GATE_MIN_CALLS}</span></Td>
              <Td>{s.n ? pct(s.winRate) : '—'}</Td>
              <Td>{s.n ? `${pct(s.wilsonLow)}–${pct(s.wilsonHigh)}` : '—'}</Td>
              <Td className="text-muted">{pct(s.bandLow)}–{pct(s.bandHigh)}</Td>
              <Td className={s.roiPct > 0 ? 'text-accent-bright' : s.roiPct < 0 ? 'text-down' : ''}>{s.n ? `${s.roiPct.toFixed(1)}%` : '—'}</Td>
              <Td className={s.pass ? 'font-semibold text-accent-bright' : 'text-down'}>{s.pass ? 'Pass' : 'Not yet'}</Td>
            </tr>
          ))}
        </Table>
      </Section>

      <div className="grid gap-6 lg:grid-cols-2">
        <Section title="Calibration (all settled calls)">
          {cal.length ? (
            <Table head={['Win chance', 'Calls', 'Predicted', 'Actual']}>
              {cal.map((r) => (
                <tr key={r.from} className="border-t border-border/50">
                  <Td>{pct(r.from)}–{pct(r.to)}</Td>
                  <Td>{r.n}</Td>
                  <Td>{pct(r.avgP)}</Td>
                  <Td className={Math.abs(r.actual - r.avgP) > 0.05 ? 'text-down' : 'text-text'}>{pct(r.actual)}</Td>
                </tr>
              ))}
            </Table>
          ) : <p className="text-sm text-muted">No settled calls yet.</p>}
        </Section>
        <Section title="Hold vs scalp (admin only)">
          {hvs.length ? (
            <Table head={['Grade', 'Market', 'Calls', 'Hold P&L', 'Scalp rules']}>
              {hvs.map((r) => (
                <tr key={`${r.grade}-${r.kind}`} className="border-t border-border/50 align-top">
                  <Td className="font-semibold text-text">{r.grade}</Td>
                  <Td>{marketLabel(r.kind)}</Td>
                  <Td>{r.n}</Td>
                  <Td className={r.holdPnl >= 0 ? 'text-accent-bright' : 'text-down'}>{usd(r.holdPnl)}</Td>
                  <Td>
                    {Object.entries(r.rules).map(([id, x]) => (
                      <div key={id} className="whitespace-nowrap">
                        <span className="font-mono text-muted">{id}</span>{' '}
                        <span className={x.pnl > r.holdPnl ? 'text-accent-bright' : 'text-text'}>{usd(x.pnl)}</span>
                        <span className="text-muted"> ({x.n})</span>
                      </div>
                    ))}
                  </Td>
                </tr>
              ))}
            </Table>
          ) : <p className="text-sm text-muted">No settled calls yet.</p>}
        </Section>
      </div>

      <Section title={`Hidden signals (last ${hidden.length})`}>
        {hidden.length ? (
          <div className="max-h-[32rem] overflow-auto">
            <Table head={['Time (UTC)', 'Market', 'Call', 'Grade', 'Win chance', 'Agree', 'Edge', 'Why hidden']}>
              {hidden.map((h) => (
                <tr key={h.id} className="border-t border-border/50">
                  <Td>{utc(h.at).replace(' UTC', '')}</Td>
                  <Td>{marketLabel(h.kind)}</Td>
                  <Td className={h.direction === 'UP' ? 'text-accent-bright' : 'text-down'}>{h.direction}</Td>
                  <Td>{h.grade}</Td>
                  <Td>{pct(h.p)}</Td>
                  <Td>{pct(h.agree)}</Td>
                  <Td>{h.edge === null ? '—' : h.edge.toFixed(3)}</Td>
                  <Td className="text-muted">{h.reason}</Td>
                </tr>
              ))}
            </Table>
          </div>
        ) : <p className="text-sm text-muted">Nothing hidden yet.</p>}
      </Section>
    </div>
  );
}

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <Card className="p-5 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-text">{title}</h2>
        {aside}
      </div>
      {children}
    </Card>
  );
}

function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead><tr>{head.map((h) => <th key={h} className="whitespace-nowrap px-2 pb-2 text-left text-xs font-medium uppercase tracking-wider text-muted">{h}</th>)}</tr></thead>
        <tbody className="tabular-nums text-text/90">{children}</tbody>
      </table>
    </div>
  );
}

function Td({ className, children }: { className?: string; children: ReactNode }) {
  return <td className={cn('whitespace-nowrap px-2 py-2', className)}>{children}</td>;
}
