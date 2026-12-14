// @vitest-environment jsdom
import { gradeRules, worthIt, type MarketWindow, type PublishedCall } from '@dexup/core';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ResultSummary } from '../../engine/src/bus.ts';
import { AgreementMeter } from '../src/components/dash/AgreementMeter';
import { CalloutPanel, CallStrip, SettledPanel } from '../src/components/dash/CalloutPanel';
import { IndicatorDrawer } from '../src/components/dash/IndicatorDrawer';
import { MarketTabs } from '../src/components/dash/MarketTabs';
import { RecentResults } from '../src/components/dash/RecentResults';
import { ConnectingPanel, EndedPanel, ScanningPanel } from '../src/components/dash/ScanningPanel';
import { TodayStats } from '../src/components/dash/TodayStats';
import { localTime } from '../src/lib/callCopy';
import {
  askFor, callSlot, centsFloor, formatTodayStats, liveDot, mergeTodayRows, panelMode, priceOk, SETTLED_SHOW_MS, SETTLING_MAX_SEC, todayStats,
  type TodayRow,
} from '../src/lib/dash';
import type { CallState } from '../src/lib/live';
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

const active = (over: Partial<PublishedCall> = {}): CallState => ({ call: call(over), public: true, outcome: null });

describe('CallStrip: the call first on a phone', () => {
  it('is the same call in one line above the chart, linking to the panel, phones only', () => {
    render(<CallStrip active={active({ direction: 'DOWN', priceToBeat: 47_269.12 })} />);
    const strip = screen.getByTestId('call-strip');
    expect(strip.getAttribute('href')).toBe('#live-call');
    expect(strip.className).toContain('lg:hidden');
    expect(strip.textContent).toContain('CALL: DOWN');
    expect(strip.textContent).toContain(`Bitcoin finishes BELOW $47,269.12 at ${localTime(w5.end)}`);
    expect(strip.querySelector('[data-icon="arrowDown"]')).toBeTruthy();
    expect(screen.getByLabelText('Grade A+')).toBeTruthy();
  });
});

describe('CalloutPanel: an active call is big and unmistakable', () => {
  it('a large "CALL: UP" headline with the direction icon, in the up colour', () => {
    render(<CalloutPanel active={active()} events={[]} ask={0.55} />);
    const head = screen.getByTestId('call-headline');
    expect(head.getAttribute('data-dir')).toBe('UP');
    expect(within(head).getByRole('heading', { name: 'CALL: UP' })).toBeTruthy();
    expect(head.querySelector('[data-icon="arrowUp"]')).toBeTruthy();
    expect(head.className).toContain('text-accent-bright');
  });

  it('DOWN reads "CALL: DOWN" in the down colour with the down arrow', () => {
    render(<CalloutPanel active={active({ direction: 'DOWN' })} events={[]} ask={null} />);
    const head = screen.getByTestId('call-headline');
    expect(within(head).getByRole('heading', { name: 'CALL: DOWN' })).toBeTruthy();
    expect(head.querySelector('[data-icon="arrowDown"]')).toBeTruthy();
    expect(head.className).toContain('text-down');
  });

  it('says it in one plain sentence: the price to beat and the window end in local time', () => {
    render(<CalloutPanel active={active({ direction: 'DOWN', priceToBeat: 47_269.12 })} events={[]} ask={null} />);
    expect(screen.getByTestId('call-sentence').textContent).toBe(`Bitcoin finishes BELOW $47,269.12 at ${localTime(w5.end)}`);
  });

  it('then grade, win chance, worth it up to, and the live Polymarket price with a check icon', () => {
    render(<CalloutPanel active={active()} events={[]} ask={0.55} />);
    expect(screen.getByLabelText('Grade A+')).toBeTruthy();
    expect(screen.getByText('win chance 72%')).toBeTruthy();
    expect(screen.getByText('worth it up to 64¢')).toBeTruthy();
    const now = screen.getByTestId('poly-now');
    expect(now.textContent).toContain('55¢');
    expect(within(now).getByRole('img', { name: 'worth it' })).toBeTruthy();
    expect(screen.getByText('27 / 31 indicators')).toBeTruthy();
    expect(screen.getByText('Heavy buying in the last minute')).toBeTruthy();
    expect(screen.queryByText('not shown')).toBeNull();
    const link = screen.getByRole('link', { name: /Open on Polymarket/ });
    expect(link.getAttribute('href')).toBe(`https://polymarket.com/event/${w5.slug}`);
  });

  it('an ask above the limit shows the x icon', () => {
    render(<CalloutPanel active={active()} events={[]} ask={0.7} />);
    const now = screen.getByTestId('poly-now');
    expect(now.textContent).toContain('70¢');
    expect(within(now).getByRole('img', { name: 'too high' })).toBeTruthy();
    expect(within(now).queryByRole('img', { name: 'worth it' })).toBeNull();
  });

  it('"Locked in · holds to settle" with a lock: the one call for this window, and no scanning anywhere', () => {
    const { container } = render(<CalloutPanel active={active()} events={[]} ask={0.55} />);
    const chip = screen.getByTestId('locked-chip');
    expect(chip.textContent).toBe('Locked in · holds to settle');
    expect(chip.querySelector('[data-icon="lock"]')).toBeTruthy();
    expect(container.textContent).not.toMatch(/scanning/i);
  });

  it('hides the Polymarket row when no live ask is available', () => {
    render(<CalloutPanel active={active()} events={[]} ask={null} />);
    expect(screen.queryByTestId('poly-now')).toBeNull();
  });

  it('warning banner (alert icon) appears on WARNING event', () => {
    const { rerender } = render(<CalloutPanel active={active()} events={[]} ask={0.55} />);
    expect(screen.queryByRole('alert')).toBeNull();
    rerender(<CalloutPanel active={active()} events={[{ callId: w5.slug, type: 'WARNING', value: 0.41 }]} ask={0.55} />);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Momentum turned against this call');
    expect(alert.querySelector('[data-icon="alert"]')).toBeTruthy();
  });

  it('lock-in banner (bolt icon) shows the bid', () => {
    render(<CalloutPanel active={active({ direction: 'DOWN' })} events={[{ callId: w5.slug, type: 'LOCK_IN', value: 0.91 }]} ask={null} />);
    const alert = screen.getByRole('alert');
    expect(alert.querySelector('[data-icon="bolt"]')).toBeTruthy();
    expect(alert.textContent).toContain('91¢');
  });

  it('worth-it price rounds down, never overstating the limit', () => {
    expect(centsFloor(0.64)).toBe('64¢');
    expect(centsFloor(0.57)).toBe('57¢');
    expect(centsFloor(0.649)).toBe('64¢');
  });
});

describe('SettledPanel: the window closed', () => {
  it('waiting for the result: still the same call, no new read', () => {
    render(<SettledPanel slot={{ state: 'settling', call: active({ direction: 'DOWN' }) }} />);
    const p = screen.getByTestId('settled-panel');
    expect(p.getAttribute('data-state')).toBe('settling');
    expect(p.textContent).toContain('Window closed: waiting for the result');
    expect(p.textContent).toContain('CALL: DOWN');
    expect(p.textContent).not.toMatch(/scanning|no call yet/i);
  });

  it('Won with a check, Lost with an x', () => {
    const { rerender } = render(<SettledPanel slot={{ state: 'settled', call: { ...active(), outcome: 'WIN' } }} />);
    let p = screen.getByTestId('settled-panel');
    expect(p.getAttribute('data-outcome')).toBe('WIN');
    expect(screen.getByRole('heading', { name: 'Won' })).toBeTruthy();
    expect(p.querySelector('[data-icon="check"]')).toBeTruthy();
    expect(p.textContent).not.toMatch(/scanning|no call yet/i);
    rerender(<SettledPanel slot={{ state: 'settled', call: { ...active(), outcome: 'LOSS' } }} />);
    p = screen.getByTestId('settled-panel');
    expect(screen.getByRole('heading', { name: 'Lost' })).toBeTruthy();
    expect(p.querySelector('[data-icon="x"]')).toBeTruthy();
  });
});

describe('ScanningPanel: no call never looks like a call', () => {
  // The owner's screenshot: warm-up, an A+ read at 97% leaning DOWN, 30/31, and no call.
  const strong = { t: 'scan', kind: '5m', agree: 30, total: 31, direction: 'DOWN', grade: 'A+', askUp: 0.5, askDown: 0.5, p: 0.97, warming: true } as const;

  it('Pro: a plain "No call yet for this window", the reason, the agreement bar, the window rule and the next window', () => {
    const { container } = render(<ScanningPanel paper={false} window={w5} nowSec={w5.start + 60} scan={strong} />);
    expect(screen.getByRole('heading', { name: 'No call yet for this window' })).toBeTruthy();
    expect(screen.getByTestId('no-call-reason').textContent).toBe('Warming up: collecting data');
    expect(screen.getByText('30 / 31 indicators')).toBeTruthy();
    expect(screen.getByText('Calls can come from 0:05 until 1:00 before close')).toBeTruthy();
    expect(screen.getByTestId('next-window').textContent).toMatch(/^Next window starts in /);
    // No lean, win chance or grade, and no admin box.
    expect(container.textContent).not.toMatch(/DOWN|97%|A\+/); // case-sensitive: "windowNo" is not DOWN
    expect(container.textContent).not.toMatch(/\blean\b|win chance|grade now/i);
    expect(container.querySelector('details')).toBeNull();
  });

  it('Pro: weak reads say what is missing for a B; a too-high price says so', () => {
    const { rerender } = render(
      <ScanningPanel paper={false} window={w5} nowSec={w5.start + 60} scan={{ t: 'scan', kind: '5m', agree: 14, total: 31, direction: 'UP', grade: 'C', askUp: 0.5, askDown: 0.5 }} />,
    );
    const b5 = gradeRules('5m').B; // per-market cutoffs (5m and 15m differ)
    expect(screen.getByTestId('no-call-reason').textContent).toBe(
      `Not strong enough yet: needs ${Math.round(b5.minP * 100)}% and ${Math.ceil(b5.minAgree * 31 - 1e-9)}/31 for a B`,
    );
    rerender(<ScanningPanel paper={false} window={w5} nowSec={w5.start + 60} scan={{ t: 'scan', kind: '5m', agree: 22, total: 31, direction: 'UP', grade: 'B', askUp: 0.62, askDown: 0.4, p: 0.62 }} />);
    const worth = Math.floor(worthIt(0.62, 0.62, undefined, '5m').maxPrice * 100 + 1e-9);
    expect(screen.getByTestId('no-call-reason').textContent).toBe(`Price too high: Polymarket is at 62¢, worth it only up to ${worth}¢`);
  });

  it('Pro: the warm-up countdown from the engine', () => {
    render(<ScanningPanel paper={false} window={w5} nowSec={w5.start + 60} scan={{ ...strong, warmup: { bars1s: 900, need1s: 900, bars1m: 23, need1m: 60 } }} />);
    expect(screen.getByTestId('no-call-reason').textContent).toBe('Warming up: 23 of 60 minutes collected (about 37 min left)');
  });

  it('admin: the live read in a small collapsed box at the bottom, labelled as not a call', () => {
    render(<ScanningPanel paper={false} admin window={w5} nowSec={w5.start + 60} scan={strong} />);
    expect(screen.getByRole('heading', { name: 'No call yet for this window' })).toBeTruthy();
    const box = screen.getByTestId('admin-read') as HTMLDetailsElement;
    expect(box.tagName).toBe('DETAILS');
    expect(box.open).toBe(false);
    expect(within(box).getByText('Admin: live read (not a call)')).toBeTruthy();
    expect(box.className).toContain('text-muted');
    for (const t of ['DOWN', '97%', 'A+', '30/31']) expect(within(box).getByText(t)).toBeTruthy();
  });

  it('admin: no p in the scan shows a dash, not a made-up number', () => {
    render(<ScanningPanel paper={false} admin window={w5} nowSec={w5.start + 60} scan={{ t: 'scan', kind: '5m', agree: 14, total: 31, direction: 'UP', grade: 'C', askUp: 0.5, askDown: 0.5 }} />);
    expect(within(screen.getByTestId('admin-read')).getByText('—')).toBeTruthy();
  });

  it('paper mode tells Pro users calls are not public yet', () => {
    render(<ScanningPanel paper scan={null} />);
    expect(screen.getByText(/private testing/)).toBeTruthy();
  });
});

describe('callSlot: which call the panel is about', () => {
  const c = (over: Partial<CallState> = {}): CallState => ({ ...active(), ...over });
  const ms = (sec: number) => sec * 1000;
  const next: MarketWindow = { kind: '5m', start: w5.end, end: w5.end + 300, slug: 'btc-updown-5m-next' };

  it('active while its window is the current one and open', () => {
    expect(callSlot([c()], '5m', w5, ms(NOW))).toMatchObject({ state: 'active' });
    expect(callSlot([c()], '5m', w5, 0)).toMatchObject({ state: 'active' }); // no clock yet
    expect(callSlot([c()], '15m', w5, ms(NOW))).toBeNull();
    expect(callSlot([], '5m', w5, ms(NOW))).toBeNull();
  });

  it('settling once the window closed, until the result arrives (at most 10 min)', () => {
    expect(callSlot([c()], '5m', next, ms(w5.end + 3))).toMatchObject({ state: 'settling' });
    expect(callSlot([c()], '5m', w5, ms(w5.end + 1))).toMatchObject({ state: 'settling' }); // window message not rolled yet
    expect(callSlot([c()], '5m', next, ms(w5.end + SETTLING_MAX_SEC + 1))).toBeNull();
    expect(callSlot([c()], '5m', next, 0)).toBeNull();
  });

  it('settled for about 10 s after a live result, then nothing (the next window takes over)', () => {
    const got = ms(w5.end + 20);
    const won = c({ outcome: 'WIN', outcomeMs: got });
    expect(callSlot([won], '5m', next, got + 1000)).toMatchObject({ state: 'settled' });
    expect(callSlot([won], '5m', next, got + SETTLED_SHOW_MS)).toBeNull();
    expect(callSlot([c({ outcome: 'WIN' })], '5m', next, got)).toBeNull(); // from a snapshot: not news
  });

  it('a new call in the next window wins over the old one', () => {
    const old = c({ outcome: null });
    const fresh = c({ call: call({ id: 'n', window: next }) });
    expect(callSlot([old, fresh], '5m', next, ms(next.start + 30))).toMatchObject({ state: 'active', call: fresh });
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

  it('MarketTabs flags a market that has a call, without a second read', () => {
    render(<MarketTabs kind="5m" onChange={() => {}} calls={{ '15m': 'DOWN' }} />);
    const t15 = screen.getByRole('tab', { name: 'BTC 15m' });
    expect(t15.getAttribute('data-call')).toBe('DOWN');
    expect(t15.querySelector('[data-icon="arrowDown"]')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'BTC 5m' }).getAttribute('data-call')).toBeNull();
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
    expect(list.querySelectorAll('[data-icon="check"]').length).toBeGreaterThan(0);
    expect(list.querySelectorAll('[data-icon="x"]').length).toBeGreaterThan(0);
    expect(within(list).getAllByRole('img', { name: 'A UP won' }).length).toBeGreaterThan(0);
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
