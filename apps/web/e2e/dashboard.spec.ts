import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { callFor, FakeGateway, resultFor, windowOf } from './fakeGateway';

const DISCLAIMER = "Not financial advice. Prediction markets are risky. Past results don't guarantee future results.";
const gw = new FakeGateway();

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => gw.start());
test.afterAll(async () => gw.stop());
test.beforeEach(() => {
  gw.plan = 'pro';
  gw.results = [];
  gw.calls = [];
  gw.healthy = true;
});

async function open(page: Page, path = '/app') {
  await page.goto(path);
  await expect(page.getByTestId('live-status')).toHaveText('live');
}

const markers = (page: Page) => page.getByTestId('live-chart');

test('dashboard renders tabs, chart canvas, and panel with fake gateway callout', async ({ page }) => {
  const past = windowOf('5m', Math.floor(Date.now() / 1000) - 900);
  gw.results = [resultFor(past, 'WIN')];
  await open(page);
  expect(gw.auths.at(-1)).toEqual({ op: 'auth', token: null }); // no Supabase in e2e: anonymous auth

  await expect(page.getByRole('tab', { name: 'BTC 5m' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: 'BTC 15m' })).toBeVisible();
  await expect(page.getByTestId('live-chart').locator('canvas').first()).toBeVisible();
  // A settled call is one tag: side, price paid (the 10 s fill), result.
  await expect(markers(page)).toHaveAttribute('data-markers', 'BUY UP 53¢ | SELL · WON');
  await expect(markers(page)).toHaveAttribute('data-price-to-beat', / est$/);
  await expect(page.getByText(DISCLAIMER).first()).toBeVisible();

  // Pro, no call yet: a plain "no call" panel; even a strong read never looks like a call.
  const w = windowOf('5m');
  gw.send({ t: 'scan', kind: '5m', agree: 30, total: 31, direction: 'DOWN', grade: 'A+', askUp: 0.55, askDown: 0.47, p: 0.97, warming: true,
    warmup: { bars1s: 900, need1s: 900, bars1m: 23, need1m: 60 } });
  const scanning = page.getByTestId('scanning-panel');
  await expect(scanning.getByRole('heading', { name: 'No call yet for this window' })).toBeVisible();
  await expect(scanning.getByTestId('no-call-reason')).toHaveText('Warming up: 23 of 60 minutes collected (about 37 min left)');
  await expect(scanning.getByText('30 / 31 indicators')).toBeVisible();
  await expect(scanning.locator(':scope > :not([data-testid=admin-read])').getByText(/97%|DOWN|A\+|Lean|Win chance/)).toHaveCount(0);
  // Pro has no admin box; an admin (or a local dev session) gets it collapsed at the bottom.
  const box = scanning.getByTestId('admin-read');
  if (await box.count()) await expect(box).not.toHaveAttribute('open', /.*/);

  for (let i = 0; i < 3; i++) gw.send({ t: 'bar', kind: '1s', bar: gw.nextBar() });

  // A callout arrives live.
  // The mocked call carries the same price to beat as the window the gateway snapshot sent.
  gw.send({ t: 'callout', call: callFor(w, { priceToBeat: gw.priceToBeat('5m') }), public: true });
  const panel = page.getByTestId('callout-panel');
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'CALL: UP' })).toBeVisible();
  await expect(panel.getByTestId('call-sentence')).toHaveText(/^Bitcoin finishes AT OR ABOVE \$[\d,]+\.\d\d at \d{1,2}:\d\d [AP]M$/);
  // The call sentence's price equals the chart's price-to-beat label.
  const chartPtb = Number((await markers(page).getAttribute('data-price-to-beat'))!.split(' ')[0]);
  await expect(panel.getByTestId('call-sentence')).toContainText(
    `$${chartPtb.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} at`,
  );
  // The trade: entry, exit (hold to the close), and what ten dollars pays.
  await expect(panel.getByTestId('trade-entry')).toContainText('Buy UP');
  await expect(panel.getByTestId('trade-exit')).toContainText('Hold to');
  await expect(panel.getByTestId('trade-payout')).toContainText('if it wins');
  await expect(panel.getByText('worth it up to 64¢')).toBeVisible();
  await expect(panel.getByText('win chance 72%')).toBeVisible();
  await expect(panel.getByTestId('poly-now')).toContainText('55¢');
  await expect(panel.getByTestId('poly-now').getByRole('img', { name: 'worth it' })).toBeVisible();
  // One call per window: nothing else on the page reads as scanning or as a second read.
  await expect(page.getByTestId('scanning-panel')).toHaveCount(0);
  await expect(page.getByText(/scanning|no call yet/i)).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'BTC 5m' })).toHaveAttribute('data-call', 'UP');
  await expect(page.getByRole('tab', { name: 'BTC 15m' })).not.toHaveAttribute('data-call', /.+/);
  await expect(panel.getByText('27 / 31 indicators')).toBeVisible();
  await expect(panel.getByRole('link', { name: /Open on Polymarket/ })).toHaveAttribute('href', `https://polymarket.com/event/${w.slug}`);
  // The open call: a BUY tag with its price and a SELL tag at the window's close.
  await expect(markers(page)).toHaveAttribute('data-markers', /^BUY UP 53¢ \| SELL · WON\|BUY UP 55¢ \| SELL \d{1,2}:\d\d [AP]M$/);

  // The price moves past the limit.
  gw.send({ t: 'scan', kind: '5m', agree: 25, total: 31, direction: 'UP', grade: 'A', askUp: 0.7, askDown: 0.31 });
  await expect(panel.getByTestId('poly-now')).toContainText('70¢');
  await expect(panel.getByTestId('poly-now').getByRole('img', { name: 'too high' })).toBeVisible();
  await expect(page.getByText(/scanning|no call yet/i)).toHaveCount(0); // a new scan is not a new read

  // The called side reaches 91¢: no "sell now" nudge (holding to the close made more).
  gw.send({ t: 'event', callId: w.slug, type: 'LOCK_IN', value: 0.91 });
  await expect(panel.getByTestId('trade-exit')).toContainText('Hold to');
  await expect(panel.getByRole('alert')).toHaveCount(0);

  // Indicator breakdown for Pro.
  await page.getByText('All 31 indicators').click();
  await expect(page.getByRole('meter', { name: 'Buy/sell delta, 1m' })).toBeVisible();

  // It settles.
  gw.send({ t: 'result', callId: w.slug, outcome: 'WIN' });
  await expect(markers(page)).toHaveAttribute('data-markers', 'BUY UP 53¢ | SELL · WON|BUY UP 55¢ | SELL · WON');
  await expect(page.getByRole('list', { name: 'Recent results' }).getByRole('listitem')).toHaveCount(2);

  // 15-second candles keep the markers.
  await page.getByRole('button', { name: '15s' }).click();
  await expect(page.getByRole('button', { name: '15s' })).toHaveAttribute('aria-pressed', 'true');
  await expect(markers(page)).toHaveAttribute('data-markers', /BUY UP 55¢ \| SELL · WON/);

  // The other market keeps its own panel; the URL follows the tab.
  await page.getByRole('tab', { name: 'BTC 15m' }).click();
  await expect(page).toHaveURL(/\?m=15m$/);
  await expect(page.getByRole('heading', { name: 'No call yet for this window' })).toBeVisible();
  await expect(markers(page)).toHaveAttribute('data-markers', '');
});

test('after the window closes the old call goes away: the panel shows the live lean until the next call', async ({ page }) => {
  const now = Math.floor(Date.now() / 1000);
  const prev = windowOf('5m', windowOf('5m', now).start - 1);
  gw.calls = [{ call: callFor(prev, { direction: 'DOWN', publishedSec: prev.start + 40 }), public: true, events: [] }];
  await open(page);
  gw.send({ t: 'scan', kind: '5m', agree: 20, total: 31, direction: 'UP', grade: 'C', askUp: 0.5, askDown: 0.5 });
  const scanning = page.getByTestId('scanning-panel');
  await expect(scanning.getByRole('heading', { name: 'Leaning UP' })).toBeVisible();
  await expect(scanning.getByText('Not a call yet')).toBeVisible();
  await expect(page.getByTestId('call-headline')).toHaveCount(0);
  await expect(page.getByTestId('callout-panel')).toHaveCount(0);
  await expect(page.getByTestId('next-window')).toContainText('Next window starts in');
});

test('a non-subscriber is refused by the gateway (4402): the subscription notice, no live data', async ({ page }) => {
  // Signed-in non-subscribers are redirected to /pricing before /app renders (access.ts); a tab whose
  // subscription ends while open is refused by the gateway, which is what this covers (no Supabase in e2e).
  gw.plan = 'none';
  await page.goto('/app?m=15m');
  await expect(page.getByTestId('ended-panel')).toBeVisible();
  await expect(page.getByText('Your subscription has ended')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Renew' })).toHaveAttribute('href', '/pricing');
  await expect(page.getByTestId('callout-panel')).toHaveCount(0);
  await expect(page.getByTestId('scanning-panel')).toHaveCount(0);
  await expect(page.getByText('Alerts')).toHaveCount(0);
  // Refused for good: the tab does not keep reconnecting.
  const tries = gw.auths.length;
  await page.waitForTimeout(1500);
  expect(gw.auths.length).toBe(tries);
});

test('shows Reconnecting… when the gateway drops, then recovers with a fresh snapshot', async ({ page }) => {
  await open(page);
  gw.dropAll();
  await expect(page.getByTestId('live-status')).toHaveText('Reconnecting…');
  await expect(page.getByRole('status').filter({ hasText: 'Reconnecting…' })).toBeVisible();
  await expect(page.getByTestId('live-status')).toHaveText('live', { timeout: 10_000 });
  expect(gw.connected).toBe(1);
});

test('a reload keeps the active call (no lock-in nudge); unhealthy feeds show data paused', async ({ page }) => {
  const w = windowOf('5m');
  gw.calls = [{ call: callFor(w), public: true, events: [{ type: 'LOCK_IN', value: 0.91, ts: Math.floor(Date.now() / 1000) - 2 }] }];
  gw.healthy = false;
  await page.goto('/app');
  await expect(page.getByTestId('live-status')).toHaveText('data paused');
  const panel = page.getByTestId('callout-panel');
  await expect(panel.getByTestId('trade-entry')).toContainText('Buy UP');
  await expect(panel.getByRole('alert')).toHaveCount(0);
  // No scan yet (or a stale one): the Polymarket row stays hidden rather than showing an old price.
  await expect(panel.getByTestId('poly-now')).toHaveCount(0);
  gw.send({ t: 'health', healthy: true });
  await expect(page.getByTestId('live-status')).toHaveText('live');
});

test('an early SELL: the card says sell now and the chart marks the SELL, live and after a reload', async ({ page }) => {
  const w = windowOf('5m');
  gw.calls = [{ call: callFor(w), public: true, events: [] }];
  await page.goto('/app');
  const panel = page.getByTestId('callout-panel');
  await expect(panel.getByTestId('trade-exit')).toContainText('Hold to');
  gw.send({ t: 'event', callId: w.slug, type: 'EXIT', value: 0.41, ts: Math.floor(Date.now() / 1000) });
  await expect(panel.getByRole('alert')).toContainText('SELL UP now');
  await expect(panel.getByTestId('trade-exit')).toContainText('about 41¢');
  await expect(markers(page)).toHaveAttribute('data-markers', /BUY UP 55¢ \| SELL 41¢$/);
  gw.calls = [{ call: callFor(w), public: true, events: [{ type: 'EXIT', value: 0.41, ts: Math.floor(Date.now() / 1000) - 2 }] }];
  await page.reload();
  await expect(page.getByTestId('callout-panel').getByRole('alert')).toContainText('SELL UP now');
});

test('the burst slider: a 1.3x call shows at 1x and is gone at 2.5x, and the setting survives a reload', async ({ page }) => {
  const w = windowOf('5m');
  gw.calls = [{ call: callFor(w, { burstZ: 1.3 }), public: true, events: [] }];
  await page.goto('/app');
  const slider = page.getByRole('slider', { name: /burst size/i });
  await expect(slider).toHaveValue('1');
  await expect(page.getByTestId('callout-panel')).toBeVisible();
  await expect(page.getByTestId('burst-stats')).toContainText('74%');
  await slider.fill('2.5');
  await expect(page.getByTestId('burst-stats')).toContainText('92%');
  await expect(page.getByTestId('callout-panel')).toHaveCount(0);
  await expect(markers(page)).toHaveAttribute('data-markers', '');
  await page.reload();
  await expect(page.getByRole('slider', { name: /burst size/i })).toHaveValue('2.5');
  await expect(page.getByTestId('callout-panel')).toHaveCount(0);
  // 15m has no burst: no slider there.
  await page.getByRole('tab', { name: 'BTC 15m' }).click();
  await expect(page.getByTestId('burst-slider')).toHaveCount(0);
});

test('on a phone the chart stacks above the panel and nothing overflows', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await open(page);
  gw.send({ t: 'callout', call: callFor(windowOf('5m')), public: true });
  const panel = page.getByTestId('callout-panel');
  await expect(panel).toBeVisible();
  const chart = await page.getByTestId('live-chart').boundingBox();
  const box = await panel.boundingBox();
  expect(chart!.y + chart!.height).toBeLessThanOrEqual(box!.y);
  // The call is still the first thing on a phone: a one-line strip above the chart, linking to the panel.
  const strip = page.getByTestId('call-strip');
  await expect(strip).toContainText('CALL: UP');
  expect((await strip.boundingBox())!.y).toBeLessThan(chart!.y);
  await expect(strip).toHaveAttribute('href', '#live-call');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test('every interval draws real candles from the socket, and the choice survives a reload', async ({ page }) => {
  await open(page);
  const group = page.getByRole('group', { name: 'Candle size' });
  await expect(group.getByRole('button')).toHaveText(['1s', '15s', '1m', '5m', '15m', '1h']);
  await expect(group.getByRole('button', { name: '1m' })).toHaveAttribute('aria-pressed', 'true');
  for (const [name, label] of [['1s', '1-second'], ['15m', '15-minute'], ['1h', '1-hour']] as const) {
    await group.getByRole('button', { name, exact: true }).click();
    await expect(page.getByRole('img', { name: `Live Bitcoin ${label} chart with callout markers` })).toBeVisible();
  }
  await page.reload();
  await expect(page.getByTestId('live-status')).toHaveText('live');
  await expect(group.getByRole('button', { name: '1h' })).toHaveAttribute('aria-pressed', 'true');
});

// Screenshots for review: SHOTS=1 npx playwright test dashboard (written to <repo>/screenshots, gitignored).
test('screenshots', async ({ browser }) => {
  test.skip(!process.env.SHOTS, 'set SHOTS=1 to take screenshots');
  test.setTimeout(120_000);
  const out = resolve(__dirname, '../../../screenshots');
  mkdirSync(out, { recursive: true });
  const w = windowOf('5m');
  const prev = windowOf('5m', w.start - 1);
  const history = [
    resultFor(windowOf('5m', w.start - 600), 'WIN', { grade: 'A+' }),
    resultFor(windowOf('5m', w.start - 1200), 'LOSS', { direction: 'DOWN', grade: 'B' }),
    resultFor(windowOf('5m', w.start - 2400), 'WIN'),
    resultFor(windowOf('5m', w.start - 3600), 'WIN', { direction: 'DOWN' }),
  ];
  const strongWarmup = {
    t: 'scan', kind: '5m', agree: 30, total: 31, direction: 'DOWN', grade: 'A+', askUp: 0.5, askDown: 0.5, p: 0.97, warming: true,
    warmup: { bars1s: 900, need1s: 900, bars1m: 23, need1m: 60 },
  } as const;
  for (const [label, viewport] of [['desktop', { width: 1440, height: 900 }], ['mobile', { width: 375, height: 812 }]] as const) {
    for (const state of ['nocall', 'call', 'lean'] as const) {
      gw.plan = 'pro';
      gw.results = history;
      gw.calls = state === 'lean'
        ? [{ call: callFor(prev, { direction: 'DOWN', grade: 'A', p: 0.68, maxPrice: 0.6, priceToBeat: gw.priceToBeat('5m'), publishedSec: prev.start + 40 }), public: true, events: [] }]
        : [];
      const ctx = await browser.newContext({ viewport, colorScheme: 'dark' });
      const page = await ctx.newPage();
      await open(page);
      if (state === 'nocall') {
        gw.send(strongWarmup);
        await expect(page.getByTestId('no-call-reason')).toContainText('Warming up');
      } else if (state === 'call') {
        gw.send({ t: 'scan', kind: '5m', agree: 27, total: 31, direction: 'DOWN', grade: 'A+', askUp: 0.46, askDown: 0.55, p: 0.74 });
        gw.send({ t: 'callout', call: callFor(w, { direction: 'DOWN', priceToBeat: gw.priceToBeat('5m'), publishedSec: Math.max(w.start + 5, Math.floor(Date.now() / 1000) - 60) }), public: true });
        await expect(page.getByTestId('callout-panel')).toBeVisible();
      } else {
        gw.send({ t: 'scan', kind: '5m', agree: 20, total: 31, direction: 'UP', grade: 'C', askUp: 0.5, askDown: 0.5 });
        await expect(page.getByRole('heading', { name: 'Leaning UP' })).toBeVisible();
      }
      await page.waitForTimeout(600);
      // The live no-call state is shot against the running dev server; this one is the owner's warm-up case.
      const name = state === 'nocall' ? `panel-nocall-warmup-${label}` : `panel-${state}-${label}`;
      await page.screenshot({ path: resolve(out, `${name}.png`), fullPage: true });
      await ctx.close();
    }
  }
});
