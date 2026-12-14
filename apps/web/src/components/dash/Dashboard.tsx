'use client';

import type { MarketKind } from '@dexup/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadPrefs, savePrefs, shouldAlert, DEFAULT_PREFS, type AlertPrefs } from '../../lib/alerts';
import { cn } from '../../lib/cn';
import { askFor, liveDot, mergeTodayRows, panelMode, type TodayRow } from '../../lib/dash';
import { useLive, type LiveHook } from '../../lib/live';
import { LiveChart } from '../chart/LiveChart';
import { CHART_INTERVALS, chartBars, type ChartInterval } from '../../lib/bars';
import { useChartHistory, useChartInterval } from '../../lib/useChartHistory';
import { Card } from '../ui/Card';
import { Countdown } from '../ui/Countdown';
import { AlertSettings } from './AlertSettings';
import { CalloutPanel } from './CalloutPanel';
import { IndicatorDrawer } from './IndicatorDrawer';
import { MarketTabs } from './MarketTabs';
import { RecentResults } from './RecentResults';
import { ConnectingPanel, ScanningPanel } from './ScanningPanel';
import { TodayStats } from './TodayStats';

export interface DashboardProps {
  initialKind: MarketKind;
  liveUrl: string;
  /** Admins see everything the gateway sends, whatever their plan. */
  isAdmin: boolean;
  /** PUBLIC_MODE off: calls are admin-only for now. */
  paper: boolean;
  /** Sign-in is not configured on this server: the tab connects anonymously. */
  guest: boolean;
  /** Dev-only local Pro session (LOCAL_USER=pro): shows a small badge, no sign-in notice. */
  local?: boolean;
  /** Today's settled public calls from the database (live results are merged in). */
  today: TodayRow[];
}

const DOT = { neutral: 'bg-muted/60', bad: 'bg-down', live: 'bg-accent-bright animate-pulse-dot' } as const;

function StatusDot({ status, healthy }: Pick<LiveHook, 'status' | 'healthy'>) {
  const { label, tone } = liveDot(status, healthy);
  return (
    <span data-testid="live-status" className="inline-flex items-center gap-2 text-sm text-muted">
      <span className={cn('h-2 w-2 rounded-full', DOT[tone])} aria-hidden="true" />
      {label}
    </span>
  );
}

function IntervalSwitch({ value, onChange }: { value: ChartInterval; onChange: (v: ChartInterval) => void }) {
  return (
    <div role="group" aria-label="Candle size" className="inline-flex flex-wrap rounded-lg border border-border bg-bg p-0.5 text-xs">
      {CHART_INTERVALS.map((v) => (
        <button
          key={v}
          type="button"
          aria-pressed={value === v}
          onClick={() => onChange(v)}
          className={cn('rounded-md px-2 py-1 font-semibold sm:px-2.5', value === v ? 'bg-surface-2 text-text ring-1 ring-accent' : 'text-muted hover:text-text')}
        >
          {v}
        </button>
      ))}
    </div>
  );
}

function usePrefs(): [AlertPrefs, (p: AlertPrefs) => void] {
  const [prefs, setPrefs] = useState<AlertPrefs>(DEFAULT_PREFS);
  useEffect(() => setPrefs(loadPrefs()), []);
  const update = useCallback((p: AlertPrefs) => {
    setPrefs(p);
    savePrefs(p);
  }, []);
  return [prefs, update];
}

/** Wall clock (ms), ticking every second, for staleness checks that must update without new messages. */
function useNowMs(): number {
  const [now, setNow] = useState(0);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/** Plays the callout sound once for each call that arrives live while its window is still open. */
function useCalloutSound(live: LiveHook, prefs: AlertPrefs): void {
  const heard = useRef<string | null>(null);
  const newest = live.freshCallIds.at(-1) ?? null;
  useEffect(() => {
    if (!newest || newest === heard.current) return;
    heard.current = newest;
    const c = live.calls.find((x) => x.call.id === newest);
    if (!c || c.call.window.end <= Date.now() / 1000 || !shouldAlert(prefs, c.call.grade)) return;
    void new Audio('/sounds/callout.mp3').play().catch(() => {});
  }, [newest, live.calls, prefs]);
}

/** The /app dashboard (spec §6.1): tabs, countdown and live state, the chart, and the callout panel. */
export function Dashboard({ initialKind, liveUrl, isAdmin, paper, guest, local, today }: DashboardProps) {
  const [kind, setKind] = useState<MarketKind>(initialKind);
  const [interval, setInterval_] = useChartInterval();
  const live = useLive(kind, liveUrl);
  const history = useChartHistory(interval, live.bars1s[0]?.t ?? null);
  const bars = useMemo(
    () => chartBars(interval, { bars1s: live.bars1s, bars15s: live.bars15s, bars1m: live.bars1m }, history),
    [interval, live.bars1s, live.bars15s, live.bars1m, history],
  );
  const [prefs, setPrefs] = usePrefs();
  useCalloutSound(live, prefs);
  const nowMs = useNowMs();

  // A guest socket (no Supabase) only gets 'pro' from the engine's dev-only LOCAL_VIEWER mode: treat it as admin.
  const admin = isAdmin || (guest && live.plan === 'pro');
  const entitled = live.plan === 'pro' || admin;
  const todayRows = useMemo(() => mergeTodayRows(today, live.results), [today, live.results]);
  const active = live.activeCall;
  const mode = panelMode({ plan: live.plan, isAdmin: admin, hasCall: !!active, paper });

  const pick = (k: MarketKind) => {
    setKind(k);
    window.history.replaceState(null, '', `?m=${k}`);
  };

  return (
    <div data-testid="dashboard" data-plan={live.plan ?? ''}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <MarketTabs kind={kind} onChange={pick} />
        <div className="flex items-center gap-4">
          <span className="text-sm text-muted">
            window closes{' '}
            {live.window ? <Countdown toSec={live.window.end} className="text-base" /> : <span className="tabular-nums text-text">--:--</span>}
          </span>
          <StatusDot status={live.status} healthy={live.healthy} />
        </div>
      </div>

      {local ? (
        <p className="mt-3"><span className="rounded-full border border-border px-2 py-0.5 text-xs text-muted">Local dev session</span></p>
      ) : guest ? (
        <p className="mt-3 text-xs text-muted">Sign-in is not set up on this server, so this is the guest view of the live feed.</p>
      ) : null}
      {live.authFailed ? (
        <p role="status" className="mt-3 text-xs text-down">
          We could not confirm your sign-in, so this is the free feed. Sign out and back in to fix it.
        </p>
      ) : null}

      <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,7fr)_minmax(0,3fr)]">
        <div className="min-w-0 space-y-4">
          <Card className="overflow-hidden p-3 sm:p-4">
            <div className="flex flex-wrap items-center justify-between gap-3 px-1 pb-2">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h1 className="text-sm font-semibold text-text">Bitcoin price</h1>
                <span className="text-xs text-muted">
                  {live.priceToBeat !== null
                    ? <>price to beat <span className="tabular-nums text-text">{live.priceToBeat.toLocaleString('en-US', { maximumFractionDigits: 2 })}</span>{live.priceToBeatEst ? ' (est.)' : ''}</>
                    : 'price to beat not set yet'}
                </span>
              </div>
              <IntervalSwitch value={interval} onChange={setInterval_} />
            </div>
            <div className="relative h-[320px] sm:h-[440px] lg:h-[520px]">
              <LiveChart
                kind={kind}
                bars={bars}
                interval={interval}
                window={live.window}
                priceToBeat={live.priceToBeat}
                priceToBeatEst={live.priceToBeatEst}
                calls={live.calls}
                results={live.results}
              />
              {live.status !== 'live' ? (
                <div className="pointer-events-none absolute inset-0 grid place-items-center">
                  <span role="status" className="rounded-full border border-border bg-bg/90 px-4 py-2 text-sm text-text">
                    {live.ready || live.status === 'reconnecting' ? 'Reconnecting…' : 'Connecting to live data…'}
                  </span>
                </div>
              ) : null}
            </div>
          </Card>
          {entitled && active ? <IndicatorDrawer votes={active.call.votes} /> : null}
        </div>

        <div className="min-w-0 space-y-4">
          {mode === 'connecting' ? (
            <ConnectingPanel />
          ) : mode === 'call' && active ? (
            <CalloutPanel active={active} events={live.events} ask={askFor(live.scan, active.call.direction, nowMs)} />
          ) : (
            <ScanningPanel entitled={mode !== 'upgrade'} paper={mode === 'paper'} scan={live.scan} />
          )}
          <Card className="space-y-4 p-5">
            <TodayStats rows={todayRows} />
            <RecentResults results={live.results} kind={kind} />
          </Card>
          {entitled ? (
            <Card className="p-5">
              <AlertSettings prefs={prefs} onChange={setPrefs} />
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}
