import { createServer } from 'node:http';
import process from 'node:process';
import { Bus } from './bus.ts';
import { createDb, type Db } from './db/client.ts';
import * as repo from './db/repo.ts';
import { Health, parsePrimaryVenues } from './feeds/health.ts';
import { FeedHub } from './feeds/hub.ts';
import { Gateway, toResultSummary } from './gateway.ts';
import { ClobBooks } from './polymarket/clob.ts';
import { waitForMarket } from './polymarket/gamma.ts';
import { ChainlinkTwap } from './polymarket/rtds.ts';
import { Runner, type RunnerRepo } from './runner.ts';

/**
 * Ticks run this long after each second boundary. Trades are bucketed by exchange timestamp and
 * arrive tens of ms later; a trade for an already-closed second is dropped (lateCount), so give
 * them time to land before closing the bar.
 */
const TICK_OFFSET_MS = 250;
const MARKET_POLL_MS = 2_000;
const SHUTDOWN_TIMEOUT_MS = 10_000;

const log = (msg: string) => console.log(`[engine] ${msg}`);

/** Loads ./.env when this Node has process.loadEnvFile; a missing file is fine. */
function loadEnv(): void {
  if (typeof process.loadEnvFile !== 'function') return;
  try {
    process.loadEnvFile();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log(`.env not loaded: ${(err as Error).message}`);
  }
}

/** Comma-separated ids (ADMIN_USER_IDS). */
function parseIdList(raw: string | undefined): Set<string> {
  return new Set((raw ?? '').split(',').map((s) => s.trim()).filter(Boolean));
}

function bindRepo(db: Db): RunnerRepo {
  return {
    insertCallout: (call, isPublic) => repo.insertCallout(db, call, isPublic),
    setEntryFill: (id, price, at) => repo.setEntryFill(db, id, price, at),
    insertEvent: (id, type, at, value) => repo.insertEvent(db, id, type, at, value),
    insertHidden: (row) => repo.insertHidden(db, row),
    upsertBars1s: (bars) => repo.upsertBars1s(db, bars),
    insertBar1m: (bar) => repo.insertBar1m(db, bar),
    getKillSwitch: () => repo.getKillSwitch(db),
    recentBars1s: (sinceSec) => repo.recentBars1s(db, sinceSec),
  };
}

async function main(): Promise<void> {
  loadEnv();
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');

  const health = new Health(parsePrimaryVenues());
  const hub = new FeedHub({ health });
  const books = new ClobBooks();
  const chainlink = new ChainlinkTwap();
  const bus = new Bus();
  const { db, close } = createDb(url);
  const runner = new Runner({
    hub,
    health,
    books,
    chainlink,
    waitForMarket: (window, opts) => waitForMarket(window, { ...opts, intervalMs: MARKET_POLL_MS }),
    repo: bindRepo(db),
    bus,
    publicMode: process.env.PUBLIC_MODE,
    // TODO(Task 14): hooks.onCallout / onEntryFill start shadow scalps; start the resolver next to the gateway.
    // TODO(Task 15): hooks.onCallout / onEvent send web push.
  });
  log(`PUBLIC_MODE=${process.env.PUBLIC_MODE === 'true' ? 'true' : 'false (paper mode: callouts admin-only)'}`);

  await runner.warmUp(Math.floor(Date.now() / 1000));
  hub.start();
  books.start();
  chainlink.start();
  const gateway = new Gateway({
    bus,
    port: Number(process.env.GATEWAY_PORT ?? 8080),
    jwtSecret: process.env.SUPABASE_JWT_SECRET,
    adminIds: parseIdList(process.env.ADMIN_USER_IDS),
    planFor: (userId) => repo.planFor(db, userId),
    snapshotState: () => runner.snapshotState(),
    recentResults: async (opts) => (await repo.recentResults(db, opts)).map(toResultSummary),
    callInfo: async (id) => {
      const row = await repo.calloutById(db, id);
      return row ? { publishedSec: Math.floor(row.publishedAt.getTime() / 1000), public: row.public } : null;
    },
  });
  await gateway.start();

  const port = Number(process.env.HEALTH_PORT ?? 8081);
  const server = createServer((req, res) => {
    if (req.method === 'GET' && req.url?.split('?')[0] === '/healthz') {
      const healthy = health.healthy(Date.now());
      res.writeHead(healthy ? 200 : 503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ healthy }));
      return;
    }
    res.writeHead(404).end();
  });
  server.listen(port, () => log(`/healthz on :${port}`));

  let stopping = false;
  let timer: NodeJS.Timeout | null = null;
  let inFlight: Promise<void> | null = null;
  let lastSec = 0;
  const schedule = () => {
    timer = setTimeout(loop, 1000 - (Date.now() % 1000) + TICK_OFFSET_MS);
  };
  const loop = () => {
    if (stopping) return;
    const sec = Math.floor(Date.now() / 1000);
    if (sec > lastSec) {
      if (inFlight) log(`tick ${sec} skipped: previous tick still running`);
      else {
        lastSec = sec;
        inFlight = runner.tick(sec).finally(() => void (inFlight = null));
      }
    }
    schedule();
  };
  schedule();

  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    log(`${signal}: shutting down`);
    setTimeout(() => {
      log('shutdown timed out');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS).unref();
    if (timer) clearTimeout(timer);
    server.close();
    await gateway.close();
    hub.stop();
    books.stop();
    chainlink.stop();
    runner.stop();
    await inFlight;
    await runner.flush();
    await close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error(`[engine] fatal: ${(err as Error)?.stack ?? String(err)}`);
  process.exit(1);
});
