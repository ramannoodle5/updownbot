/**
 * Deployment smoke test. Connects to the engine gateway as an admin and waits (up to 15 minutes by
 * default) for a snapshot, 60 live bars, a window for both markets, a scan and healthy feeds. With
 * --site it also checks that /, /results and /pricing return 200.
 *
 *   npm run smoke -- --gateway wss://live.example.com/live --site https://example.com
 *
 * Admin token: --token <jwt>, or SMOKE_TOKEN, or minted here from SUPABASE_JWT_SECRET and the
 * first id in ADMIN_USER_IDS (both read from the environment / ./.env).
 */
import { createHmac } from 'node:crypto';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { SmokeTally } from './smokeTally.ts';

const PAGES = ['/', '/results', '/pricing'];
const HEALTH_POLL_MS = 15_000;

const b64url = (v: string | Buffer) => Buffer.from(v).toString('base64url');

/** A Supabase-shaped HS256 access token for `sub`, valid for one hour. */
function mintToken(secret: string, sub: string): string {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({ sub, role: 'authenticated', aud: 'authenticated', iat: now, exp: now + 3600 }));
  const sig = createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}

function adminToken(flag: string | undefined): string {
  const given = flag ?? process.env.SMOKE_TOKEN;
  if (given) return given;
  const secret = process.env.SUPABASE_JWT_SECRET;
  const admin = (process.env.ADMIN_USER_IDS ?? '').split(',').map((s) => s.trim()).find(Boolean);
  if (!secret || !admin) throw new Error('need --token, SMOKE_TOKEN, or SUPABASE_JWT_SECRET + ADMIN_USER_IDS');
  return mintToken(secret, admin);
}

/** wss://live.example.com/live → https://live.example.com/healthz */
function defaultHealthz(gateway: string): string {
  const u = new URL(gateway);
  u.protocol = u.protocol === 'wss:' ? 'https:' : 'http:';
  u.pathname = '/healthz';
  u.search = '';
  return u.toString();
}

async function probe(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    return res.ok && ((await res.json()) as { healthy?: unknown }).healthy === true;
  } catch {
    return false;
  }
}

async function checkPages(site: string): Promise<string[]> {
  const failures: string[] = [];
  for (const path of PAGES) {
    const url = new URL(path, site).toString();
    try {
      const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(30_000) });
      console.log(`[smoke] GET ${url} → ${res.status}`);
      if (res.status !== 200) failures.push(`${path} returned ${res.status}`);
    } catch (err) {
      failures.push(`${path} failed: ${(err as Error).message}`);
    }
  }
  return failures;
}

function watchGateway(gateway: string, token: string, healthz: string, timeoutMs: number): Promise<string[]> {
  const tally = new SmokeTally();
  return new Promise((resolve) => {
    const ws = new WebSocket(gateway);
    let finished = false;
    const finish = (extra: string[] = []) => {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      clearInterval(healthTimer);
      ws.close();
      resolve([...extra, ...tally.missing()]);
    };
    const deadline = setTimeout(() => finish(['timed out']), timeoutMs);
    const pollHealth = async () => {
      if (tally.missing().includes('health:true')) tally.healthProbe(await probe(healthz));
      if (tally.done()) finish();
    };
    const healthTimer = setInterval(() => void pollHealth(), HEALTH_POLL_MS);
    void pollHealth();
    ws.addEventListener('open', () => ws.send(JSON.stringify({ op: 'auth', token })));
    ws.addEventListener('message', (ev) => {
      let msg: unknown;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      const t = (msg as { t?: unknown })?.t;
      if (t === 'plan' || t === 'snapshot' || t === 'window' || t === 'health') console.log(`[smoke] got ${String(t)}`);
      tally.record(msg);
      if (tally.done()) finish();
    });
    ws.addEventListener('close', (ev) => finish([`gateway closed (${ev.code} ${ev.reason})`]));
    ws.addEventListener('error', () => finish(['gateway connection error']));
  });
}

async function main(): Promise<void> {
  if (typeof process.loadEnvFile === 'function') {
    try {
      process.loadEnvFile();
    } catch {
      /* no .env */
    }
  }
  const { values } = parseArgs({
    options: {
      gateway: { type: 'string' },
      site: { type: 'string' },
      healthz: { type: 'string' },
      token: { type: 'string' },
      'timeout-min': { type: 'string', default: '15' },
    },
  });
  if (!values.gateway) throw new Error('usage: smoke --gateway wss://live.<domain>/live [--site https://<domain>]');
  const timeoutMs = Number(values['timeout-min']) * 60_000;
  const healthz = values.healthz ?? defaultHealthz(values.gateway);

  const failures = values.site ? await checkPages(values.site) : [];
  console.log(`[smoke] watching ${values.gateway} (health: ${healthz}, up to ${values['timeout-min']} min)`);
  failures.push(...(await watchGateway(values.gateway, adminToken(values.token), healthz, timeoutMs)));

  if (failures.length) {
    console.error(`[smoke] FAIL:\n  - ${failures.join('\n  - ')}`);
    process.exit(1);
  }
  console.log('[smoke] PASS');
}

main().catch((err) => {
  console.error(`[smoke] ${(err as Error).message}`);
  process.exit(1);
});
