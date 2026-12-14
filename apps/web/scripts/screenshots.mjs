// Takes full-page screenshots of key pages from a running server.
// Usage: node apps/web/scripts/screenshots.mjs [baseUrl] [outDir]
// Uses the installed Microsoft Edge (or Chrome) so no browser download is needed.
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const base = process.argv[2] ?? 'http://localhost:3100';
const out = resolve(process.argv[3] ?? 'screenshots');
const pages = (process.env.PAGES ?? '/,/pricing,/results').split(',');
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'msedge' });
for (const [label, viewport] of [['desktop', { width: 1440, height: 900 }], ['mobile', { width: 390, height: 844 }]]) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, colorScheme: 'dark' });
  const page = await ctx.newPage();
  for (const path of pages) {
    await page.goto(base + path, { waitUntil: 'networkidle' });
    const name = (path === '/' ? 'home' : path.replace(/^\//, '').replace(/[\/?=&]/g, '_')) + `-${label}.png`;
    await page.screenshot({ path: resolve(out, name), fullPage: true });
    console.log(resolve(out, name));
  }
  await ctx.close();
}
await browser.close();
