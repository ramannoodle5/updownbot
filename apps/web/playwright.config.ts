import { defineConfig } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT ?? 3100);
/** The dashboard spec runs a fake engine gateway here; the server hands this URL to /app at request time. */
const LIVE_PORT = Number(process.env.E2E_LIVE_PORT ?? 8799);

// Smoke tests against a production build (`npm run -w web build` first).
// Uses the installed Microsoft Edge by default (PW_CHANNEL=chrome for Chrome), so no browser download is needed.
export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  use: {
    baseURL: `http://localhost:${PORT}`,
    channel: process.env.PW_CHANNEL ?? 'msedge',
    colorScheme: 'dark',
  },
  webServer: {
    command: `npx next start -p ${PORT}`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: true,
    timeout: 60_000,
    // Public mode, so Pro sees the scanning panel (in paper mode it says calls are private for now).
    env: { NEXT_PUBLIC_LIVE_URL: `ws://127.0.0.1:${LIVE_PORT}/live`, PUBLIC_MODE: 'true' },
  },
});
