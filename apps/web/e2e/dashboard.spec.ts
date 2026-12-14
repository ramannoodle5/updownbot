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
  await expect(markers(page)).toHaveAttribute('data-markers', 'A ✅');
  await expect(markers(page)).toHaveAttribute('data-price-to-beat', / est$/);
  await expect(page.getByText(DISCLAIMER).first()).toBeVisible();

  // Pro, no call yet: scanning with a live agreement meter.
  const w = windowOf('5m');
  gw.send({ t: 'scan', kind: '5m', agree: 21, total: 31, direction: 'UP', grade: 'B', askUp: 0.55, askDown: 0.47 });
  await expect(page.getByText('Scanning… no call worth taking yet')).toBeVisible();
  await expect(page.getByText('21 / 31 indicators')).toBeVisible();

  for (let i = 0; i < 3; i++) gw.send({ t: 'bar', kind: '1s', bar: gw.nextBar() });

  // A callout arrives live.
  gw.send({ t: 'callout', call: callFor(w), public: true });
  const panel = page.getByTestId('callout-panel');
  await expect(panel).toBeVisible();
  await expect(panel.getByText('worth it up to 64¢')).toBeVisible();
  await expect(panel.getByText('win chance 72%')).toBeVisible();
  await expect(panel.getByTestId('poly-now')).toContainText('55¢ ✓');
  await expect(panel.getByText('27 / 31 indicators')).toBeVisible();
  await expect(panel.getByRole('link', { name: /Open on Polymarket/ })).toHaveAttribute('href', `https://polymarket.com/event/${w.slug}`);
  await expect(markers(page)).toHaveAttribute('data-markers', 'A ✅|A+');

  // The price moves past the limit.
  gw.send({ t: 'scan', kind: '5m', agree: 25, total: 31, direction: 'UP', grade: 'A', askUp: 0.7, askDown: 0.31 });
  await expect(panel.getByTestId('poly-now')).toContainText('70¢ ✗');

  // Momentum turns.
  gw.send({ t: 'event', callId: w.slug, type: 'WARNING', value: 0.41 });
  await expect(panel.getByRole('alert')).toContainText('Momentum turned against this call');

  // Indicator breakdown for Pro.
  await page.getByText('All 31 indicators').click();
  await expect(page.getByRole('meter', { name: 'Buy/sell delta, 1m' })).toBeVisible();

  // It settles.
  gw.send({ t: 'result', callId: w.slug, outcome: 'WIN' });
  await expect(markers(page)).toHaveAttribute('data-markers', 'A ✅|A+ ✅');
  await expect(page.getByRole('list', { name: 'Recent results' }).getByRole('listitem')).toHaveCount(2);

  // 15-second candles keep the markers.
  await page.getByRole('button', { name: '15s' }).click();
  await expect(page.getByRole('button', { name: '15s' })).toHaveAttribute('aria-pressed', 'true');
  await expect(markers(page)).toHaveAttribute('data-markers', /A\+ ✅/);

  // The other market keeps its own panel; the URL follows the tab.
  await page.getByRole('tab', { name: 'BTC 15m' }).click();
  await expect(page).toHaveURL(/\?m=15m$/);
  await expect(page.getByText('Scanning… no call worth taking yet')).toBeVisible();
  await expect(markers(page)).toHaveAttribute('data-markers', '');
});

test('free user sees the upgrade prompt and calls 15 minutes late', async ({ page }) => {
  gw.plan = 'free';
  await open(page, '/app?m=15m');
  await expect(page.getByRole('tab', { name: 'BTC 15m' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('Live calls are for Pro. Free shows every call 15 minutes later.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Go Pro for live calls' })).toHaveAttribute('href', '/pricing');
  await expect(page.getByTestId('callout-panel')).toHaveCount(0);
  await expect(page.getByText('Alerts')).toHaveCount(0);

  // A delayed call from an old window arrives with its result: a marker, never a live panel.
  const old = windowOf('15m', Math.floor(Date.now() / 1000) - 1800);
  gw.send({ t: 'callout', call: callFor(old, { direction: 'DOWN', grade: 'B', publishedSec: old.start + 60 }), public: true });
  gw.send({ t: 'result', callId: old.slug, outcome: 'LOSS' });
  await expect(markers(page)).toHaveAttribute('data-markers', 'B ❌');
  await expect(page.getByTestId('callout-panel')).toHaveCount(0);
});

test('shows Reconnecting… when the gateway drops, then recovers with a fresh snapshot', async ({ page }) => {
  await open(page);
  gw.dropAll();
  await expect(page.getByTestId('live-status')).toHaveText('Reconnecting…');
  await expect(page.getByRole('status').filter({ hasText: 'Reconnecting…' })).toBeVisible();
  await expect(page.getByTestId('live-status')).toHaveText('live', { timeout: 10_000 });
  expect(gw.connected).toBe(1);
});

test('a reload keeps the active call and its warning; unhealthy feeds show data paused', async ({ page }) => {
  const w = windowOf('5m');
  gw.calls = [{ call: callFor(w), public: true, events: [{ type: 'WARNING', value: 0.41, ts: Math.floor(Date.now() / 1000) - 2 }] }];
  gw.healthy = false;
  await page.goto('/app');
  await expect(page.getByTestId('live-status')).toHaveText('data paused');
  const panel = page.getByTestId('callout-panel');
  await expect(panel.getByRole('alert')).toContainText('Momentum turned against this call');
  // No scan yet (or a stale one): the Polymarket row stays hidden rather than showing an old price.
  await expect(panel.getByTestId('poly-now')).toHaveCount(0);
  gw.send({ t: 'health', healthy: true });
  await expect(page.getByTestId('live-status')).toHaveText('live');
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
  const out = resolve(__dirname, '../../../screenshots');
  mkdirSync(out, { recursive: true });
  const w = windowOf('5m');
  gw.results = [
    resultFor(windowOf('5m', w.start - 300), 'WIN', { grade: 'A+' }),
    resultFor(windowOf('5m', w.start - 1200), 'LOSS', { direction: 'DOWN', grade: 'B' }),
    resultFor(windowOf('5m', w.start - 2400), 'WIN'),
    resultFor(windowOf('5m', w.start - 3600), 'WIN', { direction: 'DOWN' }),
  ];
  for (const [label, viewport] of [['desktop', { width: 1440, height: 900 }], ['mobile', { width: 390, height: 844 }]] as const) {
    for (const plan of ['pro', 'free'] as const) {
      gw.plan = plan;
      const ctx = await browser.newContext({ viewport, colorScheme: 'dark' });
      const page = await ctx.newPage();
      await open(page);
      if (plan === 'pro') {
        gw.send({ t: 'scan', kind: '5m', agree: 27, total: 31, direction: 'UP', grade: 'A+', askUp: 0.55, askDown: 0.46 });
        gw.send({ t: 'callout', call: callFor(w, { publishedSec: Math.max(w.start + 5, Math.floor(Date.now() / 1000) - 60) }), public: true });
        await expect(page.getByTestId('callout-panel')).toBeVisible();
      }
      await page.waitForTimeout(600);
      await page.screenshot({ path: resolve(out, `app-${plan}-${label}.png`), fullPage: true });
      await ctx.close();
    }
  }
});
