// @vitest-environment jsdom
import { gradeRules, worthIt, type MarketWindow, type PublishedCall } from '@dexup/core';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ResultSummary } from '../../engine/src/bus.ts';
import { AgreementMeter } from '../src/components/dash/AgreementMeter';
import { backOf10, CalloutPanel, CallStrip, payoutOf10 } from '../src/components/dash/CalloutPanel';
import { IndicatorDrawer } from '../src/components/dash/IndicatorDrawer';
import { MarketTabs } from '../src/components/dash/MarketTabs';
import { RecentResults } from '../src/components/dash/RecentResults';
import { ConnectingPanel, EndedPanel, ScanningPanel } from '../src/components/dash/ScanningPanel';
import { TodayStats } from '../src/components/dash/TodayStats';
import { localTime } from '../src/lib/callCopy';
import {
  askFor, callSlot, centsFloor, formatTodayStats, liveDot, mergeTodayRows, panelMode, priceOk, todayStats,
  type TodayRow,
} from '../src/lib/dash';
import type { CallState } from '../src/lib/live';
import { parsePushBody } from '../src/lib/pushSub';
import { BurstSlider } from '../src/components/dash/BurstSlider';
import { burstShown, parseBurst } from '../src/lib/burst';
import { fireEvent } from '@testing-library/react';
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

  it('then grade, win chance, and ENTRY: buy the side at the live Polymarket price with a check icon', () => {
    render(<CalloutPanel active={active()} events={[]} ask={0.55} />);
    expect(screen.getByLabelText('Grade A+')).toBeTruthy();
    expect(screen.getByText('win chance 72%')).toBeTruthy();
    const entry = screen.getByTestId('trade-entry');
    expect(entry.textContent).toContain('Buy UP');
    expect(within(entry).getByText('worth it up to 64¢')).toBeTruthy();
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
    expect(screen.getByTestId('trade-entry').textContent).toContain('too high now');
  });

  it('EXIT: hold to the close, with the price to beat; and what $10 pays at the live price', () => {
    render(<CalloutPanel active={active({ direction: 'DOWN', priceToBeat: 47_269.12 })} events={[]} ask={0.5} />);
    expect(screen.getByTestId('trade-exit').textContent).toBe(`ExitHold to ${localTime(w5.end)} · pays $1 a share if Bitcoin is below $47,269.12, unless a SELL comes first`);
    expect(screen.getByTestId('trade-payout').textContent).toBe('$10 pays$20.00 if it wins');
  });

  it('SELL: the early exit turns the Exit row into a sell alert with the price and what $10 comes back as', () => {
    render(<CalloutPanel active={active({ askAtPublish: 0.5 })} events={[{ callId: w5.slug, type: 'EXIT', value: 0.41, ts: w5.start + 120 }]} ask={0.4} />);
    const exit = screen.getByTestId('trade-exit');
    expect(exit.getAttribute('role')).toBe('alert');
    expect(exit.textContent).toContain('SELL UP now');
    expect(exit.textContent).toContain('about 41¢');
    expect(screen.getByTestId('trade-payout').textContent).toBe('$10 back$8.20 if you sell at 41¢');
    expect(backOf10(0.5, 0.41)).toBe('$8.20');
  });

  it('a lock-in, or another call SELL, is not a sell for this call', () => {
    render(<CalloutPanel active={active()} events={[{ callId: w5.slug, type: 'LOCK_IN', value: 0.91 }, { callId: 'other', type: 'EXIT', value: 0.3 }]} ask={0.55} />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTestId('trade-exit').textContent).toContain('Hold to');
  });

  it('without a live ask, the payout uses the price when the call was made', () => {
    render(<CalloutPanel active={active({ askAtPublish: 0.62 })} events={[]} ask={null} />);
    expect(screen.getByTestId('trade-payout').textContent).toContain('$16.13');
    expect(payoutOf10(0.62)).toBe('$16.13');
  });

  it('the one call for this window: no scanning anywhere', () => {
    const { container } = render(<CalloutPanel active={active()} events={[]} ask={0.55} />);
    expect(container.textContent).not.toMatch(/scanning/i);
  });

  it('hides the Polymarket row when no live ask is available', () => {
    render(<CalloutPanel active={active()} events={[]} ask={null} />);
    expect(screen.queryByTestId('poly-now')).toBeNull();
  });

  it('no lock-in nudge and never a "momentum turned" warning (the only early exit is the measured SELL)', () => {
    const { container } = render(<CalloutPanel active={active({ direction: 'DOWN' })} events={[{ callId: w5.slug, type: 'LOCK_IN', value: 0.91 }]} ask={null} />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(container.textContent).not.toMatch(/lock in|sell now|momentum turned/i);
  });

  it('worth-it price rounds down, never overstating the limit', () => {
    expect(centsFloor(0.64)).toBe('64¢');
    expect(centsFloor(0.57)).toBe('57¢');
    expect(centsFloor(0.649)).toBe('64¢');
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

  it('Pro: after warm-up the headline names the lean, marked as not a call, with no grade or win chance', () => {
    const { container, rerender } = render(<ScanningPanel paper={false} window={w5} nowSec={w5.start + 60} scan={{ ...strong, warming: false }} />);
    const h = screen.getByRole('heading', { name: 'Leaning DOWN' });
    expect(h.getAttribute('data-dir')).toBe('DOWN');
    expect(screen.getByText('Not a call yet')).toBeTruthy();
    expect(container.querySelector('[data-icon="arrowDown"]')).toBeTruthy();
    expect(container.textContent).not.toMatch(/97%|A\+|win chance|CALL:/i);
    expect(container.querySelector('[data-testid="call-headline"]')).toBeNull();
    rerender(<ScanningPanel paper={false} window={w5} nowSec={w5.start + 60} scan={{ t: 'scan', kind: '5m', agree: 9, total: 31, direction: 'UP', grade: 'D', askUp: 0.5, askDown: 0.5 }} />);
    expect(screen.getByRole('heading', { name: 'Leaning UP' }).getAttribute('data-dir')).toBe('UP');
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

  it('nothing once its window closed, even before the result arrives (the panel shows the lean again)', () => {
    expect(callSlot([c()], '5m', next, ms(w5.end + 3))).toBeNull();
    expect(callSlot([c()], '5m', w5, ms(w5.end + 1))).toBeNull(); // window message not rolled yet
    expect(callSlot([c({ outcome: 'WIN', outcomeMs: ms(w5.end + 20) })], '5m', next, ms(w5.end + 21))).toBeNull();
    expect(callSlot([c()], '5m', next, 0)).toBeNull();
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

  it('RecentResults shows the last 25 for the market', () => {
    const rs: ResultSummary[] = Array.from({ length: 30 }, (_, i) => ({
      id: `r${i}`, kind: i === 0 ? '15m' : '5m', slug: `r${i}`, windowStart: 0, windowEnd: 300, publishedSec: NOW - i * 300,
      direction: 'UP', grade: 'A', p: 0.7, askAtPublish: 0.5, entryFill: null, priceToBeat: 1,
      outcome: i % 3 === 0 ? 'LOSS' : 'WIN', pnlUsd: null, public: true,
    }));
    render(<RecentResults results={rs} kind="5m" />);
    const list = screen.getByRole('list', { name: 'Recent results' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(25);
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
      row('e', 'A+', 'WIN', NOW - 13 * 3600), // yesterday (UTC)
      row('f', 'A+', 'WIN', NOW - 60, false), // paper mode call
    ];
    const s = todayStats(rows, NOW);
    expect(s).toEqual({ 'A+': { wins: 1, settled: 2 } }); // the old A and B rows are ignored
    expect(formatTodayStats(s)).toBe('A+ 1/2');
  });

  it('in the practice view counts only the paper calls (public = false)', () => {
    const rows = [
      row('a', 'A+', 'WIN'), // public: not counted in practice
      row('p1', 'A+', 'WIN', NOW - 60, false), row('p2', 'A+', 'LOSS', NOW - 120, false),
      row('p3', 'B', 'WIN', NOW - 180, false), // old B call: ignored, row('p4', 'A+', 'VOID', NOW - 240, false),
      row('p5', 'A+', 'WIN', NOW - 13 * 3600, false), // yesterday (UTC)
    ];
    expect(todayStats(rows, NOW, true)).toEqual({ 'A+': { wins: 1, settled: 2 } });
  });

  it('TodayStats labels the practice view', () => {
    render(<TodayStats rows={[row('p1', 'A+', 'WIN', NOW - 60, false)]} nowSec={NOW} practice />);
    expect(screen.getByText(/Today’s practice calls/)).toBeTruthy();
    expect(screen.getByText('A+ 1/1')).toBeTruthy();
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
    expect(screen.getByText('A+ 1/1')).toBeTruthy();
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
    expect(parsePushBody({ subscription: sub, aPlusOnly: true })).toEqual({ ...sub, aPlusOnly: true, minBurst: 1 });
    expect(parsePushBody({ subscription: sub })).toEqual({ ...sub, aPlusOnly: false, minBurst: 1 });
  });
  it('keeps the burst slider value, clamped to 1x..2.5x', () => {
    expect(parsePushBody({ subscription: sub, minBurst: 1.75 })!.minBurst).toBe(1.75);
    expect(parsePushBody({ subscription: sub, minBurst: 9 })!.minBurst).toBe(2.5);
    expect(parsePushBody({ subscription: sub, minBurst: 0 })!.minBurst).toBe(1);
    expect(parsePushBody({ subscription: sub, minBurst: 'x' })!.minBurst).toBe(1);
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

describe('burst slider', () => {
  it('stored value: snapped to 0.25 steps within 1x..2.5x, default 1x', () => {
    expect(parseBurst(null)).toBe(1);
    expect(parseBurst('1.6')).toBe(1.5);
    expect(parseBurst('7')).toBe(2.5);
    expect(parseBurst('0.2')).toBe(1);
    expect(parseBurst('junk')).toBe(1);
  });

  it('filters 5m burst calls by size; calls without a size (15m) always show', () => {
    expect(burstShown(1.2, 1)).toBe(true);
    expect(burstShown(1.2, 1.5)).toBe(false);
    expect(burstShown(2.5, 2.5)).toBe(true);
    expect(burstShown(null, 2.5)).toBe(true);
    expect(burstShown(undefined, 2.5)).toBe(true);
  });

  it('shows the tested calls a day, win rate and profit for the setting, and reports moves', () => {
    const moves: number[] = [];
    render(<BurstSlider value={1} onChange={(v) => moves.push(v)} />);
    const stats = screen.getByTestId('burst-stats');
    expect(stats.textContent).toBe('Calls a day~90Won74%Profit per $1+10%');
    expect(screen.getByTestId('burst-value').textContent).toBe('at least 1×');
    fireEvent.change(screen.getByRole('slider', { name: /burst size/i }), { target: { value: '2.5' } });
    expect(moves).toEqual([2.5]);
    cleanup();
    render(<BurstSlider value={2.5} onChange={() => {}} />);
    expect(screen.getByTestId('burst-stats').textContent).toBe('Calls a day~7Won92%Profit per $1+36%');
  });
});
