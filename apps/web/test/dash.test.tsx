// @vitest-environment jsdom
import type { MarketWindow, PublishedCall } from '@dexup/core';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ResultSummary } from '../../engine/src/bus.ts';
import { AgreementMeter } from '../src/components/dash/AgreementMeter';
import { CalloutPanel } from '../src/components/dash/CalloutPanel';
import { IndicatorDrawer } from '../src/components/dash/IndicatorDrawer';
import { MarketTabs } from '../src/components/dash/MarketTabs';
import { RecentResults } from '../src/components/dash/RecentResults';
import { ConnectingPanel, EndedPanel, ScanningPanel } from '../src/components/dash/ScanningPanel';
import { TodayStats } from '../src/components/dash/TodayStats';
import { askFor, centsFloor, formatTodayStats, liveDot, mergeTodayRows, panelMode, priceOk, todayStats, type TodayRow } from '../src/lib/dash';
import { parsePushBody } from '../src/lib/pushSub';
import { DEFAULT_PREFS, loadPrefs, savePrefs, shouldAlert, vapidKeyBytes } from '../src/lib/alerts';

afterEach(cleanup);

const NOW = 1_800_000_000 - (1_800_000_000 % 86_400) + 12 * 3600; // noon UTC
const w5: MarketWindow = { kind: '5m', start: NOW - 60, end: NOW + 240, slug: `btc-updown-5m-${NOW - 60}` };

const call = (over: Partial<PublishedCall> = {}): PublishedCall => ({
  id: w5.slug, window: w5, publishedSec: NOW - 40, direction: 'UP', grade: 'A+', p: 0.72, agree: 27,
  reasons: ['Heavy buying in the last minute', 'Price is above VWAP', 'RSI reclaimed 50', 'not shown'],
  askAtPublish: 0.55, maxPrice: 0.64, edge: 0.13, priceToBeat: 100_000, modelVersion: 'v1',
  votes: { cvd1m: 0.8, rsi: -0.4 }, ...over,
});

const active = (over: Partial<PublishedCall> = {}) => ({ call: call(over), public: true, outcome: null });

describe('CalloutPanel', () => {
  it("CalloutPanel shows 'worth it up to 64¢' and ✓ when ask 55", () => {
    render(<CalloutPanel active={active()} events={[]} ask={0.55} />);
    expect(screen.getByText('worth it up to 64¢')).toBeTruthy();
    expect(screen.getByText('win chance 72%')).toBeTruthy();
    const now = screen.getByTestId('poly-now');
    expect(now.textContent).toContain('55¢');
    expect(now.textContent).toContain('✓');
    expect(screen.getByText('27 / 31 indicators')).toBeTruthy();
    expect(screen.getByText('Heavy buying in the last minute')).toBeTruthy();
    expect(screen.queryByText('not shown')).toBeNull();
    expect(screen.getByLabelText('Grade A+')).toBeTruthy();
    const link = screen.getByRole('link', { name: /Open on Polymarket/ });
    expect(link.getAttribute('href')).toBe(`https://polymarket.com/event/${w5.slug}`);
  });

  it('shows ✗ when ask 70', () => {
    render(<CalloutPanel active={active()} events={[]} ask={0.7} />);
    const now = screen.getByTestId('poly-now');
    expect(now.textContent).toContain('70¢');
    expect(now.textContent).toContain('✗');
    expect(now.textContent).not.toContain('✓');
  });

  it('hides the Polymarket row when no live ask is available', () => {
    render(<CalloutPanel active={active()} events={[]} ask={null} />);
    expect(screen.queryByTestId('poly-now')).toBeNull();
  });

  it('warning banner appears on WARNING event', () => {
    const { rerender } = render(<CalloutPanel active={active()} events={[]} ask={0.55} />);
    expect(screen.queryByRole('alert')).toBeNull();
    rerender(<CalloutPanel active={active()} events={[{ callId: w5.slug, type: 'WARNING', value: 0.41 }]} ask={0.55} />);
    expect(screen.getByRole('alert').textContent).toContain('Momentum turned against this call');
  });

  it('lock-in banner shows the bid', () => {
    render(<CalloutPanel active={active({ direction: 'DOWN' })} events={[{ callId: w5.slug, type: 'LOCK_IN', value: 0.91 }]} ask={null} />);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('⚡');
    expect(alert.textContent).toContain('91¢');
  });

  it('worth-it price rounds down, never overstating the limit', () => {
    expect(centsFloor(0.64)).toBe('64¢');
    expect(centsFloor(0.57)).toBe('57¢');
    expect(centsFloor(0.649)).toBe('64¢');
  });
});

describe('ScanningPanel', () => {
  it('Pro sees scanning with a live agreement meter', () => {
    render(<ScanningPanel paper={false} scan={{ t: 'scan', kind: '5m', agree: 19, total: 31, direction: 'DOWN', grade: 'C', askUp: 0.5, askDown: 0.5 }} />);
    expect(screen.getByText('Scanning… no call worth taking yet')).toBeTruthy();
    expect(screen.getByText('19 / 31 indicators')).toBeTruthy();
    expect(screen.getByText(/leaning DOWN/)).toBeTruthy();
  });

  it('explains why there is no call (admin): lean, win chance, grade, agreement, the reason and the window rule', () => {
    render(
      <ScanningPanel
        paper={false}
        admin
        window={w5}
        nowSec={w5.start + 60}
        scan={{ t: 'scan', kind: '5m', agree: 14, total: 31, direction: 'UP', grade: 'C', askUp: 0.5, askDown: 0.5, p: 0.55 } as never}
      />,
    );
    const why = screen.getByTestId('why-no-call');
    expect(within(why).getByText('UP')).toBeTruthy();
    expect(within(why).getByText('55%')).toBeTruthy();
    expect(within(why).getByText('C')).toBeTruthy();
    expect(screen.getByText('Not strong enough yet: needs 58% and 18/31 indicators for a B')).toBeTruthy();
    expect(screen.getByText('Calls can come from 0:05 until 1:00 before close')).toBeTruthy();
  });

  it('Pro never sees a C/D letter or the win chance of a read below B', () => {
    render(
      <ScanningPanel
        paper={false}
        window={w5}
        nowSec={w5.start + 60}
        scan={{ t: 'scan', kind: '5m', agree: 14, total: 31, direction: 'UP', grade: 'C', askUp: 0.5, askDown: 0.5, p: 0.55 } as never}
      />,
    );
    const why = screen.getByTestId('why-no-call');
    expect(within(why).getByText('below B')).toBeTruthy();
    expect(within(why).queryByText('C')).toBeNull();
    expect(within(why).queryByText('55%')).toBeNull();
    expect(within(why).getByText('—')).toBeTruthy();
    expect(screen.getByText('Not strong enough yet: needs 58% and 18/31 indicators for a B')).toBeTruthy();
  });

  it('without a win chance in the scan it shows a dash, not a made-up number', () => {
    render(<ScanningPanel paper={false} window={w5} nowSec={w5.start + 60} scan={{ t: 'scan', kind: '5m', agree: 14, total: 31, direction: 'UP', grade: 'C', askUp: 0.5, askDown: 0.5 }} />);
    expect(within(screen.getByTestId('why-no-call')).getByText('—')).toBeTruthy();
  });

  it('paper mode tells Pro users calls are not public yet', () => {
    render(<ScanningPanel paper scan={null} />);
    expect(screen.getByText(/private testing/)).toBeTruthy();
  });
});

describe('EndedPanel (no free tier: the gateway refused the socket)', () => {
  it('an expired subscription: "Your subscription has ended" + Renew → /pricing', () => {
    render(<EndedPanel reason="ended" />);
    expect(screen.getByText('Your subscription has ended')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Renew' }).getAttribute('href')).toBe('/pricing');
    expect(screen.queryByText(/free/i)).toBeNull();
    expect(screen.queryByText(/15 minutes/)).toBeNull();
  });

  it('a sign-in the gateway could not confirm asks to sign in again', () => {
    render(<EndedPanel reason="auth" />);
    expect(screen.getByText(/could not confirm your sign-in/)).toBeTruthy();
    expect(screen.queryByText('Your subscription has ended')).toBeNull();
  });

  it('a local dev session refused by the engine names the engine setting', () => {
    render(<EndedPanel reason="local" />);
    expect(screen.getByText(/LOCAL_VIEWER=admin/)).toBeTruthy();
  });
});

describe('pieces', () => {
  it('AgreementMeter', () => {
    render(<AgreementMeter agree={27} total={31} />);
    expect(screen.getByText('27 / 31 indicators')).toBeTruthy();
    expect(screen.getByRole('meter').getAttribute('aria-valuenow')).toBe('27');
  });

  it('MarketTabs marks the selected market', () => {
    render(<MarketTabs kind="15m" onChange={() => {}} />);
    expect(screen.getByRole('tab', { name: 'BTC 15m' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'BTC 5m' }).getAttribute('aria-selected')).toBe('false');
  });

  it('RecentResults shows the last 10 for the market', () => {
    const rs: ResultSummary[] = Array.from({ length: 14 }, (_, i) => ({
      id: `r${i}`, kind: i === 0 ? '15m' : '5m', slug: `r${i}`, windowStart: 0, windowEnd: 300, publishedSec: NOW - i * 300,
      direction: 'UP', grade: 'A', p: 0.7, askAtPublish: 0.5, entryFill: null, priceToBeat: 1,
      outcome: i % 3 === 0 ? 'LOSS' : 'WIN', pnlUsd: null, public: true,
    }));
    render(<RecentResults results={rs} kind="5m" />);
    const list = screen.getByRole('list', { name: 'Recent results' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(10);
    expect(list.textContent).toContain('✅');
    expect(list.textContent).toContain('❌');
  });

  it('IndicatorDrawer lists all 31 votes in four groups', () => {
    render(<IndicatorDrawer votes={{ cvd1m: 0.8 }} />);
    expect(screen.getAllByRole('meter')).toHaveLength(31);
    for (const g of ['Order flow', 'Trend', 'Momentum', 'Volatility']) expect(screen.getByText(g)).toBeTruthy();
  });
});

describe('today stats', () => {
  const row = (id: string, grade: string, outcome: TodayRow['outcome'], publishedSec = NOW - 600, pub = true): TodayRow =>
    ({ id, grade, outcome, publishedSec, public: pub });

  it('counts wins / settled per grade for today, excluding VOID, hidden and yesterday', () => {
    const rows = [
      row('a', 'A+', 'WIN'), row('b', 'A+', 'LOSS'), row('c', 'A+', 'VOID'), row('d', 'A', 'WIN'),
      row('e', 'B', 'WIN', NOW - 13 * 3600), // yesterday (UTC)
      row('f', 'B', 'WIN', NOW - 60, false), // paper mode call
    ];
    const s = todayStats(rows, NOW);
    expect(s).toEqual({ 'A+': { wins: 1, settled: 2 }, A: { wins: 1, settled: 1 }, B: { wins: 0, settled: 0 } });
    expect(formatTodayStats(s)).toBe('A+ 1/2 · A 1/1 · B 0/0');
  });

  it('merges server rows with live results without double counting', () => {
    const live: ResultSummary[] = [{
      id: 'a', kind: '5m', slug: 'a', windowStart: 0, windowEnd: 0, publishedSec: NOW - 600, direction: 'UP', grade: 'A+',
      p: 0.7, askAtPublish: 0.5, entryFill: null, priceToBeat: 1, outcome: 'WIN', pnlUsd: null, public: true,
    }];
    const merged = mergeTodayRows([row('a', 'A+', 'WIN'), row('z', 'B', 'LOSS')], live);
    expect(merged.map((r) => r.id).sort()).toEqual(['a', 'z']);
  });

  it('TodayStats renders the line', () => {
    render(<TodayStats rows={[row('a', 'A+', 'WIN')]} nowSec={NOW} />);
    expect(screen.getByText('A+ 1/1 · A 0/0 · B 0/0')).toBeTruthy();
  });
});

describe('askFor', () => {
  const scan = { t: 'scan' as const, kind: '5m' as const, agree: 1, total: 31, direction: 'UP' as const, grade: 'B' as const, askUp: 0.55, askDown: 0.47, receivedMs: 10_000 };
  it('picks the called side ask from the scan of the same market', () => {
    expect(askFor(scan, 'UP', 10_500)).toBe(0.55);
    expect(askFor(scan, 'DOWN', 10_500)).toBe(0.47);
    expect(askFor(null, 'UP', 10_500)).toBeNull();
  });
  it('a scan older than 5 s is too stale to show', () => {
    expect(askFor(scan, 'UP', 15_000)).toBe(0.55);
    expect(askFor(scan, 'UP', 15_001)).toBeNull();
  });
});

describe('price check', () => {
  it('compares the same rounded cents the panel shows', () => {
    expect(priceOk(0.64, 0.64)).toBe(true);
    expect(priceOk(0.6449, 0.649)).toBe(true); // shows 64¢ vs worth it up to 64¢
    expect(priceOk(0.646, 0.649)).toBe(false); // shows 65¢ vs 64¢
    expect(priceOk(0.57, 0.57)).toBe(true); // float noise in 0.57 * 100
  });
});

describe('panel and status', () => {
  const base = { plan: 'pro' as const, isAdmin: false, hasCall: false, paper: false };
  it('nothing is decided until the gateway says the plan', () => {
    expect(panelMode({ ...base, plan: null })).toBe('connecting');
    expect(panelMode({ ...base, plan: null, isAdmin: true })).toBe('connecting');
    expect(panelMode(base)).toBe('scanning');
    expect(panelMode({ ...base, hasCall: true })).toBe('call');
    expect(panelMode({ ...base, plan: 'none' })).toBe('ended');
    expect(panelMode({ ...base, plan: 'free' })).toBe('ended'); // no free tier any more
    expect(panelMode({ ...base, plan: 'none', hasCall: true })).toBe('ended'); // never show a call to a refused socket
    expect(panelMode({ ...base, paper: true })).toBe('paper');
    expect(panelMode({ ...base, plan: 'free', isAdmin: true, paper: true })).toBe('scanning');
  });
  it('the dot is neutral until health is known', () => {
    expect(liveDot('connecting', null)).toEqual({ label: 'Connecting…', tone: 'neutral' });
    expect(liveDot('live', null)).toEqual({ label: 'Connecting…', tone: 'neutral' });
    expect(liveDot('reconnecting', true)).toEqual({ label: 'Reconnecting…', tone: 'bad' });
    expect(liveDot('live', false)).toEqual({ label: 'data paused', tone: 'bad' });
    expect(liveDot('live', true)).toEqual({ label: 'live', tone: 'live' });
    expect(liveDot('refused', true)).toEqual({ label: 'subscription required', tone: 'bad' });
  });
});

describe('ConnectingPanel', () => {
  it('neither a live call nor the upgrade prompt', () => {
    render(<ConnectingPanel />);
    expect(screen.getByText('Connecting…')).toBeTruthy();
    expect(screen.queryByText(/subscription has ended/)).toBeNull();
  });
});

describe('parsePushBody', () => {
  const sub = { endpoint: 'https://push.example.com/abc', keys: { p256dh: 'BPk', auth: 'xyz' } };
  it('accepts a browser subscription', () => {
    expect(parsePushBody({ subscription: sub, aPlusOnly: true })).toEqual({ ...sub, aPlusOnly: true });
    expect(parsePushBody({ subscription: sub })).toEqual({ ...sub, aPlusOnly: false });
  });
  it('rejects anything else', () => {
    expect(parsePushBody(null)).toBeNull();
    expect(parsePushBody({ subscription: { ...sub, endpoint: 'http://insecure.example.com' } })).toBeNull();
    expect(parsePushBody({ subscription: { ...sub, keys: { p256dh: 1, auth: 'x' } } })).toBeNull();
    expect(parsePushBody({ subscription: { ...sub, endpoint: `https://x.example.com/${'a'.repeat(3000)}` } })).toBeNull();
  });
});

describe('alerts', () => {
  it('sound respects the on/off and A+ only switches', () => {
    expect(shouldAlert({ sound: true, push: false, aPlusOnly: false }, 'B')).toBe(true);
    expect(shouldAlert(DEFAULT_PREFS, 'A+')).toBe(false);
    expect(shouldAlert({ sound: true, push: false, aPlusOnly: true }, 'A')).toBe(false);
    expect(shouldAlert({ sound: true, push: false, aPlusOnly: true }, 'A+')).toBe(true);
    expect(shouldAlert({ sound: false, push: true, aPlusOnly: false }, 'A+')).toBe(false);
  });

  it('prefs survive a reload and bad storage falls back to defaults', () => {
    localStorage.clear();
    expect(loadPrefs()).toEqual(DEFAULT_PREFS);
    expect(DEFAULT_PREFS.sound).toBe(false); // sound is opt-in
    savePrefs({ sound: false, push: true, aPlusOnly: true });
    expect(loadPrefs()).toEqual({ sound: false, push: true, aPlusOnly: true });
    localStorage.setItem('dexup.alerts', '{not json');
    expect(loadPrefs()).toEqual(DEFAULT_PREFS);
  });

  it('decodes the base64url VAPID key', () => {
    expect([...vapidKeyBytes('AQID_w')]).toEqual([1, 2, 3, 255]);
  });
});
