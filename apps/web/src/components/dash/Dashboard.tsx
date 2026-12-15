'use client';

import type { MarketKind } from '@dexup/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parsePrefs, PREFS_KEY, shouldAlert, type AlertPrefs } from '../../lib/alerts';
import { cn } from '../../lib/cn';
import { askFor, callSlot, liveDot, mergeTodayRows, panelMode, type TodayRow } from '../../lib/dash';
import { useStored, writeStored } from '../../lib/useStored';
import { useLive, type LiveHook } from '../../lib/live';
import { LiveChart } from '../chart/LiveChart';
import { CHART_INTERVALS, chartBars, type ChartInterval } from '../../lib/bars';
import { useChartHistory, useChartInterval } from '../../lib/useChartHistory';
import { Card } from '../ui/Card';
import { Countdown } from '../ui/Countdown';
import { AlertSettings } from './AlertSettings';
import { BurstSlider } from './BurstSlider';
import { BURST_KEY, burstShown, parseBurst } from '../../lib/burst';
import { enablePush, pushSupported } from '../../lib/pushClient';
import { CallStrip, CalloutPanel } from './CalloutPanel';
import { IndicatorDrawer } from './IndicatorDrawer';
import { MarketTabs } from './MarketTabs';
import { RecentResults } from './RecentResults';
import { ConnectingPanel, EndedPanel, ScanningPanel } from './ScanningPanel';
import { TodayStats } from './TodayStats';
import { practiceView } from '../../lib/access';

export interface DashboardProps {
  initialKind: MarketKind;
  liveUrl: string;
  /** Admins see everything the gateway sends, whatever their plan. */
  isAdmin: boolean;
  /** PUBLIC_MODE off: calls are admin-only for now. */
  paper: boolean;
  /** Dev-only local Pro session (LOCAL_USER=pro): connects without a token (engine LOCAL_VIEWER=admin). */
  local?: boolean;
  /** Today's settled calls from the database (public ones, or practice ones for admins in paper mode; live results are merged in). */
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
  const prefs = useStored(PREFS_KEY, parsePrefs);
  const update = useCallback((p: AlertPrefs) => writeStored(PREFS_KEY, JSON.stringify(p)), []);
  return [prefs, update];
}

function useBurst(): [number, (v: number) => void] {
  const value = useStored(BURST_KEY, parseBurst);
  const update = useCallback((v: number) => writeStored(BURST_KEY, String(v)), []);
  return [value, update];
}

/**
 * Push alerts follow the burst slider: when push is on and the slider settles on a new value,
 * the subscription is stored again with it (the engine filters pushes by it).
 */
function usePushBurst(prefs: AlertPrefs, minBurst: number): void {
  const sent = useRef<number | null>(null);
  useEffect(() => {
    if (!prefs.push || !pushSupported()) return;
    if (sent.current === null) {
      sent.current = minBurst; // the value it was turned on with (or last stored) stands until it changes
      return;
    }
    if (sent.current === minBurst) return;
    const id = setTimeout(() => {
      sent.current = minBurst;
      void enablePush(prefs.aPlusOnly, minBurst).catch(() => {});
    }, 800);
    return () => clearTimeout(id);
  }, [prefs.push, prefs.aPlusOnly, minBurst]);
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
export function Dashboard({ initialKind, liveUrl, isAdmin, paper, local, today }: DashboardProps) {
  const [kind, setKind] = useState<MarketKind>(initialKind);
  const [interval, setInterval_] = useChartInterval();
  // The 5m burst slider: smaller 5m burst calls are left out of everything below (and alerts).
  const [minBurst, setMinBurst] = useBurst();
  const live = useLive(kind, liveUrl, minBurst);
  const history = useChartHistory(interval, live.bars1s[0]?.t ?? null);
  const bars = useMemo(
    () => chartBars(interval, { bars1s: live.bars1s, bars15s: live.bars15s, bars1m: live.bars1m }, history),
    [interval, live.bars1s, live.bars15s, live.bars1m, history],
  );
  const [prefs, setPrefs] = usePrefs();
  useCalloutSound(live, prefs);
  usePushBurst(prefs, minBurst);
  const nowMs = useNowMs();

  // Paid only: the gateway only admits Pro and admins, and refuses anyone else (plan 'none' + 4402).
  const refused = live.plan === 'none' || live.status === 'refused';
  const entitled = !refused && (live.plan === 'pro' || isAdmin);
  const todayRows = useMemo(
    () => mergeTodayRows(today, live.results).filter((r) => burstShown(r.burstZ, minBurst)),
    [today, live.results, minBurst],
  );
  // This market's call while its window is open; once it closes the panel shows the live lean again.
  const slot = entitled ? callSlot(live.calls, kind, live.window, nowMs) : null;
  const active = slot?.state === 'active' ? slot.call : null;
  const mode = refused ? 'ended' : panelMode({ plan: live.plan, isAdmin, hasCall: !!slot, paper });
  const endedReason = local ? 'local' : 'ended';

  const pick = (k: MarketKind) => {
    setKind(k);
    window.history.replaceState(null, '', `?m=${k}`);
  };

  return (
    <div data-testid="dashboard" data-plan={live.plan ?? ''}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <MarketTabs kind={kind} onChange={pick} calls={entitled ? live.callByKind : undefined} />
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
      ) : null}

      {mode === 'call' && active ? <div className="mt-4"><CallStrip active={active} /></div> : null}

      {/* Phones: chart, then the panel, then the indicator drawer. Wide screens: chart and drawer left, panel right. */}
      <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,7fr)_minmax(0,3fr)] lg:grid-rows-[auto_1fr]">
        <div className="min-w-0 lg:col-start-1 lg:row-start-1">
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
                events={live.events}
              />
              {live.status !== 'live' || refused ? (
                <div className="pointer-events-none absolute inset-0 grid place-items-center">
                  <span role="status" className="rounded-full border border-border bg-bg/90 px-4 py-2 text-sm text-text">
                    {refused
                      ? 'Live data is for subscribers'
                      : live.ready || live.status === 'reconnecting' ? 'Reconnecting…' : 'Connecting to live data…'}
                  </span>
                </div>
              ) : null}
            </div>
            {kind === '5m' ? <BurstSlider value={minBurst} onChange={setMinBurst} /> : null}
          </Card>
        </div>

        <div className="min-w-0 space-y-4 lg:col-start-2 lg:row-span-2 lg:row-start-1">
          {mode === 'ended' ? (
            <EndedPanel reason={endedReason} />
          ) : live.authFailed && live.status !== 'live' ? (
            <EndedPanel reason="auth" />
          ) : mode === 'connecting' ? (
            <ConnectingPanel />
          ) : mode === 'call' && active ? (
            <CalloutPanel active={active} events={live.events} ask={askFor(live.scan, active.call.direction, nowMs)} />
          ) : (
            <ScanningPanel paper={mode === 'paper'} admin={isAdmin} scan={live.scan} window={live.window} nowSec={nowMs ? nowMs / 1000 : undefined} />
          )}
          <Card className="space-y-4 p-5">
            <TodayStats rows={todayRows} practice={practiceView({ isAdmin, local }, !paper)} />
            <RecentResults results={live.results} kind={kind} />
          </Card>
          {entitled ? (
            <Card className="p-5">
              <AlertSettings prefs={prefs} onChange={setPrefs} minBurst={minBurst} />
            </Card>
          ) : null}
        </div>
        {slot ? (
          <div className="min-w-0 lg:col-start-1 lg:row-start-2"><IndicatorDrawer votes={slot.call.call.votes} /></div>
        ) : null}
      </div>
    </div>
  );
}
