import { expect, test } from '@playwright/test';

const DISCLAIMER = "Not financial advice. Prediction markets are risky. Past results don't guarantee future results.";

test('landing shows disclaimer and stats link', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('BTC Up/Down callouts for Polymarket, graded A+ to B');
  await expect(page.getByText(DISCLAIMER).first()).toBeVisible();
  const statsLink = page.getByRole('link', { name: 'See every call', exact: true });
  await expect(statsLink).toHaveAttribute('href', '/results');
  await statsLink.click();
  await expect(page).toHaveURL(/\/results$/);
});

test('landing works on a phone-sized screen', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Pricing' }).first()).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test('legal pages carry the draft marker for review', async ({ request }) => {
  for (const path of ['/terms', '/privacy', '/disclaimer']) {
    const html = await (await request.get(path)).text();
    expect(html).toContain('<!-- draft. Have a lawyer review before charging -->');
  }
});
