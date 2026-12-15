import { createServer } from 'node:http';
import process from 'node:process';
import { ExchangeClock, type PublishedCall } from '@dexup/core';
import { coinbaseMinuteRanges, createBackfill, dbBackfillStore, startBackfill } from './backfill.ts';
import { Bus } from './bus.ts';
import { createDb, type Db } from './db/client.ts';
import * as repo from './db/repo.ts';
import { engineHealthy, Health, parsePrimaryVenues } from './feeds/health.ts';
import { FeedHub } from './feeds/hub.ts';
import { Gateway, toResultSummary } from './gateway.ts';
import { githubClient, startHashPublisher } from './hashPublisher.ts';
import { ClobBooks } from './polymarket/clob.ts';
import { eventPrices, marketOutcome, waitForMarket } from './polymarket/gamma.ts';
import { OfficialStrikes } from './polymarket/officialStrike.ts';
import { ChainlinkTwap } from './polymarket/rtds.ts';
import { startPruner } from './pruner.ts';
import { Push, vapidFromEnv, webPushSend } from './push.ts';
import { startResolver } from './resolver.ts';
import { BAR_GRACE_MS, Runner, msToNextBarSecond, type RunnerHooks, type RunnerRepo } from './runner.ts';
import { ScalpRunner } from './scalpRunner.ts';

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
    recentBars1m: (sinceSec) => repo.recentBars1m(db, sinceSec),
    coinbaseMinuteRanges: () => coinbaseMinuteRanges(db),
    setFeedHealth: (lastSeen) => repo.setFeedHealth(db, lastSeen),
    setEngineHeartbeat: (hb) => repo.setEngineHeartbeat(db, hb),
    calloutById: (id) => repo.calloutById(db, id),
    calloutEvents: (id) => repo.calloutEventList(db, id),
  };
}

async function main(): Promise<void> {
  loadEnv();
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');

  // Parsed once: Health and the runner's late-trade check use the same list.
  const primaryVenues = parsePrimaryVenues();
  const health = new Health(primaryVenues);
  const hub = new FeedHub({ health });
  const books = new ClobBooks();
  const chainlink = new ChainlinkTwap();
  const officialStrikes = new OfficialStrikes();
  const bus = new Bus();
  const { db, close } = createDb(url);
  /** PUBLIC_MODE, parsed once: only 'true' publishes to users; anything else is paper mode. */
  const publicMode = process.env.PUBLIC_MODE === 'true';

  // Shadow scalps (admin-only): opened at the entry fill, stepped every tick, settled by the resolver.
  const scalps = new ScalpRunner({ books, insertScalp: (row) => repo.insertScalp(db, row) });
  const calledTokens = new Map<string, { call: PublishedCall; tokenId: string }>();

  const adminIds = parseIdList(process.env.ADMIN_USER_IDS);
  const vapid = vapidFromEnv();
  if (!vapid) log('VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY/VAPID_SUBJECT unset: web push disabled');
  const push = vapid
    ? new Push({
        targets: () => repo.pushTargets(db),
        deleteSubscription: (endpoint) => repo.deletePushSubscription(db, endpoint),
        send: webPushSend(vapid),
        adminIds,
        publicMode,
      })
    : null;

  const hooks: RunnerHooks = {
    onCallout: (call, ctx) => {
      calledTokens.set(call.id, { call, tokenId: ctx.tokenId });
      if (calledTokens.size > 50) calledTokens.delete(calledTokens.keys().next().value!);
      void push?.sendCalloutPush(call);
    },
    onEvent: (callId, type, value) => void push?.sendEventPush(callId, type, value),
    onEntryFill: (callId, price) => {
      const c = calledTokens.get(callId);
      calledTokens.delete(callId);
      if (c) scalps.start(c.call, price, c.tokenId);
    },
    onResume: (call, ctx, entryFill) => {
      push?.remember(call);
      if (entryFill !== null) scalps.start(call, entryFill, ctx.tokenId);
    },
    onTick: (nowSec) => scalps.tick(nowSec),
  };

  // Bars close, and windows step, on exchange time (see ExchangeClock); main ticks on its boundaries.
  const clock = new ExchangeClock({ graceMs: BAR_GRACE_MS });
  const runner = new Runner({
    hub,
    health,
    clock,
    primaryVenues,
    books,
    // Chainlink's stream if we ever have one (needs credentials), else Polymarket's published value.
    chainlink: { valueAt: (t: number) => chainlink.valueAt(t) ?? officialStrikes.valueAt(t) },
    waitForMarket: (window, opts) => waitForMarket(window, { ...opts, intervalMs: MARKET_POLL_MS }),
    repo: bindRepo(db),
    bus,
    publicMode,
    hooks,
  });
  log(`PUBLIC_MODE=${publicMode ? 'true' : 'false (paper mode: callouts and scans admin-only)'}`);

  await runner.warmUp(Math.floor(Date.now() / 1000));
  hub.start();
  books.start();
  chainlink.start();
  const gateway = new Gateway({
    bus,
    port: Number(process.env.GATEWAY_PORT ?? 8080),
    jwtSecret: process.env.SUPABASE_JWT_SECRET,
    supabaseUrl: process.env.SUPABASE_URL,
    publicMode,
    adminIds,
    localViewer: process.env.LOCAL_VIEWER === 'admin' ? 'admin' : null,
    planFor: (userId) => repo.planFor(db, userId),
    snapshotState: () => runner.snapshotState(),
    recentResults: async (opts) => {
      const rows = await repo.recentResults(db, opts);
      const exits = await repo.calloutExits(db, rows.map((r) => r.id));
      return rows.map((r) => toResultSummary(r, exits.get(r.id) ?? null));
    },
    callInfo: async (id) => {
      const row = await repo.calloutById(db, id);
      return row ? { publishedSec: Math.floor(row.publishedAt.getTime() / 1000), public: row.public } : null;
    },
  });
  await gateway.start();
  const resolver = startResolver({
    pendingCallouts: (nowSec) => repo.pendingCallouts(db, 0, nowSec),
    marketOutcome: (slug) => marketOutcome(slug),
    resolveCallout: (id, outcome, pnl) => repo.resolveCallout(db, id, outcome, pnl),
    eventPrices: (slug) => eventPrices(slug),
    recordSettlement: (slug, priceToBeat, finalPrice) => repo.recordSettlement(db, slug, priceToBeat, finalPrice),
    bus,
    onSettled: (row, result) => scalps.settle(row.id, result === 'VOID' ? null : result === row.direction),
  });
  const { GITHUB_TOKEN, HASH_REPO } = process.env;
  const hashes = startHashPublisher({
    lastDailyHash: () => repo.lastDailyHash(db),
    calloutsForDay: (day) => repo.calloutsForDay(db, day, { publicOnly: true }),
    insertDailyHash: (row) => repo.insertDailyHash(db, row),
    unpublishedHashes: () => repo.dailyHashesWithoutUrl(db),
    setDailyHashUrl: (day, url) => repo.setDailyHashUrl(db, day, url),
    github: GITHUB_TOKEN && HASH_REPO ? githubClient({ token: GITHUB_TOKEN, repo: HASH_REPO }) : null,
  });

  // bars_1s would otherwise grow ~86k rows a day; the runner only warms from the last 5 h. bars_1m keeps 25 h.
  const pruner = startPruner({
    prune: (cutoffSec) => repo.prune1s(db, cutoffSec),
    prune1m: (cutoffSec) => repo.prune1m(db, cutoffSec),
  });
  // Fills gaps in the last 25 h of bars_1m (chart history, 1m warm-up) from Binance futures klines,
  // at start and hourly; the runner reloads its 1m history after a run that added bars.
  const backfill = startBackfill(createBackfill({ store: dbBackfillStore(db) }), {
    onDone: (r) => {
      if (r.inserted > 0) void runner.loadHistory1m(Math.floor(Date.now() / 1000));
    },
  });

  const port = Number(process.env.HEALTH_PORT ?? 8081);
  const server = createServer((req, res) => {
    if (req.method === 'GET' && req.url?.split('?')[0] === '/healthz') {
      const nowMs = Date.now();
      const feeds = health.healthy(nowMs);
      const lastTickMs = runner.lastTickMs;
      // A hung loop (e.g. a stuck DB call) reports unhealthy, not just stale feeds.
      const healthy = engineHealthy({ feedsHealthy: feeds, lastTickMs, nowMs });
      res.writeHead(healthy ? 200 : 503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ healthy, feeds, tickAgeMs: lastTickMs === null ? null : nowMs - lastTickMs }));
      return;
    }
    res.writeHead(404).end();
  });
  server.listen(port, () => log(`/healthz on :${port}`));

  let stopping = false;
  let timer: NodeJS.Timeout | null = null;
  let inFlight: Promise<void> | null = null;
  let lastBarSec = -Infinity;
  // Each tick lands just after the next bar second becomes closable by exchange time (local time −
  // measured clock offset − BAR_GRACE_MS), so windows step as soon as their second's trades are in.
  // A tick at a fixed local offset (the old +250 ms) left windows up to ~1.75 s behind exchange time.
  const schedule = () => {
    const now = Date.now();
    timer = setTimeout(loop, msToNextBarSecond(now, clock.offsetMs(now)));
  };
  const loop = () => {
    if (stopping) return;
    const now = Date.now();
    const barSec = clock.closableSec(now);
    if (barSec > lastBarSec) {
      if (inFlight) log(`tick for bar second ${barSec} skipped: previous tick still running`);
      else {
        lastBarSec = barSec;
        inFlight = runner.tick(Math.floor(now / 1000)).finally(() => void (inFlight = null));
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
    resolver.stop();
    hashes.stop();
    pruner.stop();
    backfill.stop();
    await gateway.close();
    hub.stop();
    books.stop();
    chainlink.stop();
    runner.stop();
    await inFlight;
    await runner.flush();
    await scalps.flush();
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
