import type { Bar, PublishedCall } from '@dexup/core';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from 'jose';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { Bus, type ActiveCall, type LiveMessage, type Plan, type ResultSummary, type ServerMessage } from '../src/bus.ts';
import { AUTH_TIMEOUT_MS, CLOSE_SUBSCRIPTION_REQUIRED, Gateway, MAX_PAYLOAD_BYTES, RECHECK_MS, proScan, supabaseJwksUrl } from '../src/gateway.ts';

const SECRET = 'test-secret-at-least-32-bytes-long!!';
const NOW = 1_800_000_000;
const PRO = '11111111-1111-1111-1111-111111111111';
const FREE = '22222222-2222-2222-2222-222222222222';
const ADMIN = '33333333-3333-3333-3333-333333333333';
const BROKEN = '44444444-4444-4444-4444-444444444444';

const token = (sub: string, secret = SECRET) =>
  new SignJWT({ role: 'authenticated' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(secret));

const w5 = { kind: '5m' as const, start: NOW - 60, end: NOW + 240, slug: `btc-updown-5m-${NOW - 60}` };
const w15 = { kind: '15m' as const, start: NOW - 60, end: NOW + 840, slug: `btc-updown-15m-${NOW - 60}` };

const call = (id: string, publishedSec: number, window: PublishedCall['window'] = w5): PublishedCall => ({
  id, window, publishedSec, direction: 'UP', grade: 'A', p: 0.7, agree: 22, reasons: ['r'],
  askAtPublish: 0.5, maxPrice: 0.62, edge: 0.18, priceToBeat: 100_000, modelVersion: 'v0-5m', votes: {},
});

const bar = (t: number): Bar => ({
  t, o: 1, h: 1, l: 1, c: 1, buyVol: 0, sellVol: 0, trades: 0, bigBuyVol: 0, bigSellVol: 0,
  venueDelta: { 'binance-fut': 0, 'binance-spot': 0, coinbase: 0, bybit: 0 },
});

const result = (id: string, publishedSec: number, isPublic = true): ResultSummary => ({
  id, kind: '5m', slug: id, windowStart: publishedSec - 10, windowEnd: publishedSec + 290, publishedSec,
  direction: 'UP', grade: 'A', p: 0.7, askAtPublish: 0.5, entryFill: 0.51, priceToBeat: 1, outcome: 'WIN',
  pnlUsd: 90, public: isPublic,
});

interface Client {
  ws: WebSocket;
  msgs: ServerMessage[];
  closed: { code: number } | null;
  waitFor<T extends ServerMessage['t']>(t: T, pred?: (m: Extract<ServerMessage, { t: T }>) => boolean): Promise<Extract<ServerMessage, { t: T }>>;
  of<T extends ServerMessage['t']>(t: T): Extract<ServerMessage, { t: T }>[];
}

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

let gw: Gateway | null = null;
const clients: WebSocket[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.terminate();
  await gw?.close();
  gw = null;
});

function setup(opts: {
  authTimeoutMs?: number; publicMode?: boolean; localViewer?: 'admin' | null; duringResults?: () => void;
  /** Default SECRET; null = unset. */
  jwtSecret?: string | null;
  jwks?: JWTVerifyGetKey;
  supabaseUrl?: string;
} = {}) {
  const bus = new Bus();
  const plans = new Map<string, Plan>([[PRO, 'pro'], [FREE, 'free'], [ADMIN, 'free']]);
  let now = NOW;
  const resultQueries: unknown[] = [];
  const known = new Map<string, { publishedSec: number; public: boolean }>();
  const activeCall = call(w5.slug, NOW - 50);
  const activeCalls: ActiveCall[] = [{ call: activeCall, public: true, events: [{ type: 'LOCK_IN', value: 0.92, ts: NOW - 20 }] }];
  const health = { healthy: true };
  gw = new Gateway({
    bus,
    port: 0,
    host: '127.0.0.1',
    jwtSecret: opts.jwtSecret === undefined ? SECRET : opts.jwtSecret ?? undefined,
    jwks: opts.jwks,
    supabaseUrl: opts.supabaseUrl,
    publicMode: opts.publicMode ?? true,
    adminIds: new Set([ADMIN]),
    localViewer: opts.localViewer,
    planFor: async (id) => {
      if (id === BROKEN) throw new Error('db down');
      return plans.get(id) ?? 'free';
    },
    snapshotState: () => ({
      windows: [
        { window: w5, priceToBeat: 100_000, priceToBeatEst: true },
        { window: w15, priceToBeat: 100_001, priceToBeatEst: true },
      ],
      calls: [...activeCalls],
      healthy: health.healthy,
      bars1s: Array.from({ length: 900 }, (_, i) => bar(NOW - 900 + i)),
      bars1m: Array.from({ length: 300 }, (_, i) => bar(NOW - 18_000 + i * 60)),
    }),
    recentResults: async (q) => {
      resultQueries.push(q);
      opts.duringResults?.();
      return [result('old-win', NOW - 2000)];
    },
    callInfo: async (id) => known.get(id) ?? null,
    nowSec: () => now,
    authTimeoutMs: opts.authTimeoutMs,
    log: () => {},
  });
  const connect = async (auth?: string | null, expect: 'snapshot' | 'close' = 'snapshot'): Promise<Client> => {
    const port = await gw!.start();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/live`);
    clients.push(ws);
    const c: Client = {
      ws,
      msgs: [],
      closed: null,
      waitFor: async (t, pred) => {
        let hit: ServerMessage | undefined;
        await until(() => (hit = c.msgs.find((m) => m.t === t && (!pred || pred(m as never)))) !== undefined);
        return hit as never;
      },
      of: (t) => c.msgs.filter((m) => m.t === t) as never,
    };
    ws.on('message', (d) => c.msgs.push(JSON.parse(d.toString())));
    ws.on('close', (code) => void (c.closed = { code }));
    await new Promise((r, j) => ws.once('open', r).once('error', j));
    if (auth !== undefined) {
      ws.send(JSON.stringify({ op: 'auth', token: auth }));
      if (expect === 'snapshot') await c.waitFor('snapshot');
      else await until(() => c.closed !== null);
    }
    return c;
  };
  /** Publishes a health marker every socket gets and waits for it, so earlier messages have been routed. */
  let marks = 0;
  const settle = async (...cs: Client[]) => {
    const healthy = marks++ % 2 === 0;
    bus.publish({ t: 'health', healthy });
    for (const c of cs) await until(() => c.of('health').length === marks);
  };
  return {
    bus, plans, known, resultQueries, activeCall, activeCalls, health, connect, settle,
    setNow: (s: number) => void (now = s),
  };
}

describe('Gateway (paid only: no free tier, no delayed feed)', () => {
  it('snapshot on connect for a Pro subscriber', async () => {
    const s = setup();
    const pro = await s.connect(await token(PRO));
    expect(pro.msgs[0]).toEqual({ t: 'plan', plan: 'pro' });
    const snap = await pro.waitFor('snapshot');
    expect(snap.windows.map((w) => w.window.kind)).toEqual(['5m', '15m']);
    expect(snap.windows[0]!.priceToBeat).toBe(100_000);
    expect(snap.calls).toEqual([{ call: s.activeCall, public: true, events: [{ type: 'LOCK_IN', value: 0.92, ts: NOW - 20 }] }]);
    expect(snap.healthy).toBe(true);
    expect(snap.bars1s).toHaveLength(900);
    expect(snap.bars1m).toHaveLength(300);
    expect(snap.results.map((r) => r.id)).toEqual(['old-win']);
    expect(s.resultQueries.slice(-2)).toEqual([{ limit: 25, publicOnly: true, kind: '5m' }, { limit: 25, publicOnly: true, kind: '15m' }]);
  });

  it('a signed-in user without Pro gets {t:plan, plan:none} and is closed with 4402', async () => {
    expect(CLOSE_SUBSCRIPTION_REQUIRED).toBe(4402);
    const s = setup();
    const free = await s.connect(await token(FREE), 'close');
    expect(free.msgs).toEqual([{ t: 'plan', plan: 'none' }]);
    expect(free.closed!.code).toBe(4402);
    expect(s.resultQueries).toEqual([]); // no snapshot was built
  });

  it('an anonymous socket gets plan none and is closed with 4402 (no free feed)', async () => {
    const s = setup();
    const anon = await s.connect(null, 'close');
    expect(anon.msgs).toEqual([{ t: 'plan', plan: 'none' }]);
    expect(anon.closed!.code).toBe(4402);
  });

  it('refused sockets never receive bars, windows or health', async () => {
    const s = setup();
    const pro = await s.connect(await token(PRO));
    const free = await s.connect(await token(FREE), 'close');
    s.bus.publish({ t: 'bar', kind: '1s', bar: bar(NOW) });
    await s.settle(pro);
    expect(free.msgs.map((m) => m.t)).toEqual(['plan']);
  });

  it('a plan lookup failure closes with 1011 (retryable), not 4402', async () => {
    const s = setup();
    const broken = await s.connect(await token(BROKEN), 'close');
    expect(broken.closed!.code).toBe(1011);
    expect(broken.msgs).toEqual([]);
  });

  it('pro gets callout, scan, event, bar and result live', async () => {
    const s = setup();
    const pro = await s.connect(await token(PRO));
    const c = call('c1', NOW);
    s.bus.publish({ t: 'callout', call: c, public: true });
    s.bus.publish({ t: 'scan', kind: '5m', agree: 20, total: 31, direction: 'UP', grade: 'A', askUp: 0.55, askDown: 0.47 });
    s.bus.publish({ t: 'event', callId: 'c1', type: 'LOCK_IN', value: 0.92 });
    s.bus.publish({ t: 'bar', kind: '1s', bar: bar(NOW) });
    s.bus.publish({ t: 'result', callId: 'c1', outcome: 'WIN' });
    await s.settle(pro);
    expect(pro.of('callout')).toEqual([{ t: 'callout', call: c, public: true }]);
    expect(pro.of('scan')).toHaveLength(1);
    expect(pro.of('event')).toHaveLength(1);
    expect(pro.of('bar')).toHaveLength(1);
    expect(pro.of('result')).toEqual([{ t: 'result', callId: 'c1', outcome: 'WIN' }]);
  });

  it('paper-mode callout reaches admin only (an admin needs no subscription)', async () => {
    const s = setup();
    const admin = await s.connect(await token(ADMIN)); // ADMIN's profile plan is 'free'
    const pro = await s.connect(await token(PRO));
    expect(admin.msgs[0]).toEqual({ t: 'plan', plan: 'pro' });
    const c = call('paper', NOW);
    s.bus.publish({ t: 'callout', call: c, public: false });
    s.bus.publish({ t: 'event', callId: 'paper', type: 'LOCK_IN', value: 0.91 });
    s.bus.publish({ t: 'result', callId: 'paper', outcome: 'LOSS' });
    await s.settle(admin, pro);
    expect(admin.of('callout')).toEqual([{ t: 'callout', call: c, public: false }]);
    expect(admin.of('event')).toHaveLength(1);
    expect(admin.of('result')).toHaveLength(1);
    expect(pro.of('callout')).toEqual([]);
    expect(pro.of('event')).toEqual([]);
    expect(pro.of('result')).toEqual([]);
    // Admin snapshots ask for every result, public or not.
    await s.connect(await token(ADMIN));
    expect(s.resultQueries.slice(-2)).toEqual([{ limit: 25, publicOnly: false, kind: '5m' }, { limit: 25, publicOnly: false, kind: '15m' }]);
  });

  it('result for a call published before this process started is gated via the database', async () => {
    const s = setup();
    s.known.set('older', { publishedSec: NOW - 100, public: true });
    const pro = await s.connect(await token(PRO));
    const admin = await s.connect(await token(ADMIN));
    s.bus.publish({ t: 'result', callId: 'older', outcome: 'LOSS' });
    s.bus.publish({ t: 'result', callId: 'unknown', outcome: 'WIN' });
    await s.settle(pro, admin);
    expect(pro.of('result').map((m) => m.callId)).toEqual(['older']);
    expect(admin.of('result').map((m) => m.callId)).toEqual(['older', 'unknown']);
  });

  it('lapse: a recheck that finds no Pro sends plan none and closes with 4402', async () => {
    const s = setup();
    expect(RECHECK_MS).toBe(60_000);
    const pro = await s.connect(await token(PRO));
    await gw!.recheckPlans(); // no change → no message
    await s.settle(pro);
    expect(pro.of('plan')).toHaveLength(1);
    s.plans.set(PRO, 'free');
    await gw!.recheckPlans();
    await until(() => pro.closed !== null);
    expect(pro.of('plan').at(-1)).toEqual({ t: 'plan', plan: 'none' });
    expect(pro.closed!.code).toBe(4402);
  });

  it('an admin without a subscription is never closed by the recheck', async () => {
    const s = setup();
    const admin = await s.connect(await token(ADMIN));
    await gw!.recheckPlans();
    await s.settle(admin);
    expect(admin.closed).toBeNull();
    expect(admin.of('plan')).toHaveLength(1);
  });

  it('snapshot carries feed health', async () => {
    const s = setup();
    s.health.healthy = false;
    const pro = await s.connect(await token(PRO));
    expect((await pro.waitFor('snapshot')).healthy).toBe(false);
  });

  it('snapshot: recently ended calls are gated like active ones, with their events', async () => {
    const s = setup();
    const w0 = { kind: '5m' as const, start: NOW - 1260, end: NOW - 960, slug: `btc-updown-5m-${NOW - 1260}` };
    const ended = call(w0.slug, NOW - 1250, w0);
    const paper = call('paper-ended', NOW - 1250, { ...w0, slug: 'paper-ended' });
    s.activeCalls.push(
      { call: ended, public: true, events: [{ type: 'LOCK_IN', value: 0.93, ts: NOW - 1000 }] },
      { call: paper, public: false, events: [] },
    );
    const pro = await s.connect(await token(PRO));
    const admin = await s.connect(await token(ADMIN));
    const ids = (c: Client) => c.of('snapshot')[0]!.calls.map((x) => x.call.id);
    expect(ids(pro)).toEqual([s.activeCall.id, ended.id]);
    expect(ids(admin)).toEqual([s.activeCall.id, ended.id, paper.id]);
    expect(pro.of('snapshot')[0]!.calls[1]!.events).toEqual([{ type: 'LOCK_IN', value: 0.93, ts: NOW - 1000 }]);
    s.bus.publish({ t: 'result', callId: ended.id, outcome: 'WIN' });
    await s.settle(pro);
    expect(pro.of('result')).toEqual([{ t: 'result', callId: ended.id, outcome: 'WIN' }]);
  });

  it('pro scan includes asks', async () => {
    const s = setup();
    const pro = await s.connect(await token(PRO));
    s.bus.publish({ t: 'scan', kind: '15m', agree: 18, total: 31, direction: 'DOWN', grade: 'B', askUp: 0.41, askDown: 0.6 });
    s.bus.publish({ t: 'scan', kind: '5m', agree: 12, total: 31, direction: 'UP', grade: 'C', askUp: null, askDown: null });
    await s.settle(pro);
    expect(pro.of('scan')).toEqual([
      { t: 'scan', kind: '15m', agree: 18, total: 31, direction: 'DOWN', grade: 'B', askUp: 0.41, askDown: 0.6 },
      { t: 'scan', kind: '5m', agree: 12, total: 31, direction: 'UP', grade: 'C', askUp: null, askDown: null },
    ]);
  });

  it('Pro never receives the win chance or the C/D letter of a read below B (or any win chance while warming); admin gets everything', async () => {
    const s = setup();
    const admin = await s.connect(await token(ADMIN));
    const pro = await s.connect(await token(PRO));
    const base = { t: 'scan', kind: '5m', agree: 12, total: 31, direction: 'UP', askUp: 0.55, askDown: 0.47 } as const;
    const scans: LiveMessage[] = [
      { ...base, grade: 'A', p: 0.67, pUp: 0.67 },
      { ...base, grade: 'B', p: 0.6, pUp: 0.6 },
      { ...base, grade: 'C', p: 0.55, pUp: 0.55 },
      { ...base, grade: 'D', p: 0.51, pUp: 0.51 },
      { ...base, grade: 'A+', p: 0.81, pUp: 0.81, warming: true, warmup: { bars1s: 120, need1s: 600, bars1m: 3, need1m: 60 } },
      { ...base, grade: 'D', p: 0.51, pUp: 0.51, warming: true, warmup: { bars1s: 120, need1s: 600, bars1m: 3, need1m: 60 } },
    ];
    for (const m of scans) s.bus.publish(m);
    await s.settle(admin, pro);
    expect(admin.of('scan')).toEqual(scans);
    const warmup = { bars1s: 120, need1s: 600, bars1m: 3, need1m: 60 };
    expect(pro.of('scan')).toEqual([
      { ...base, grade: 'A', p: 0.67, pUp: 0.67 },
      { ...base, grade: 'B', p: 0.6, pUp: 0.6 },
      { ...base, grade: 'C' },
      { ...base, grade: 'C' },
      { ...base, grade: 'A+', warming: true, warmup },
      { ...base, grade: 'C', warming: true, warmup },
    ]);
    // Checked on the raw frames too: no sub-B p, pUp or D reaches the Pro socket at all.
    for (const m of pro.of('scan')) {
      if (m.t !== 'scan') continue;
      expect(m.grade).not.toBe('D');
      if (m.grade === 'C' || m.warming) expect(Object.keys(m)).not.toEqual(expect.arrayContaining(['p']));
    }
  });

  it('proScan leaves A+/A/B reads untouched and never mutates the bus message', () => {
    const m = { t: 'scan', kind: '15m', agree: 9, total: 31, direction: 'DOWN', grade: 'D', askUp: null, askDown: null, p: 0.5, pUp: 0.5 } as const;
    const copy = { ...m };
    expect(proScan(m)).toEqual({ t: 'scan', kind: '15m', agree: 9, total: 31, direction: 'DOWN', grade: 'C', askUp: null, askDown: null });
    expect(m).toEqual(copy);
    const b = { ...m, grade: 'B' as const, p: 0.6, pUp: 0.4 };
    expect(proScan(b)).toBe(b);
  });

  it('paper mode: scan goes to admins only', async () => {
    const s = setup({ publicMode: false });
    const admin = await s.connect(await token(ADMIN));
    const pro = await s.connect(await token(PRO));
    s.bus.publish({ t: 'scan', kind: '5m', agree: 20, total: 31, direction: 'UP', grade: 'A', askUp: 0.55, askDown: 0.47 });
    await s.settle(admin, pro);
    expect(admin.of('scan')).toHaveLength(1);
    expect(pro.of('scan')).toEqual([]);
  });

  describe('localViewer', () => {
    const publishBoth = (s: ReturnType<typeof setup>) => {
      s.bus.publish({ t: 'callout', call: call('paper-1', NOW), public: false });
      s.bus.publish({ t: 'scan', kind: '5m', agree: 20, total: 31, direction: 'UP', grade: 'A', askUp: 0.55, askDown: 0.47 });
    };

    it('anonymous socket is treated as admin: paper callout and scan, plan pro', async () => {
      const s = setup({ publicMode: false, localViewer: 'admin', jwtSecret: null });
      const anon = await s.connect(null);
      publishBoth(s);
      await s.settle(anon);
      expect(anon.of('plan')).toEqual([{ t: 'plan', plan: 'pro' }]);
      expect(anon.of('callout')).toHaveLength(1);
      expect(anon.of('scan')).toHaveLength(1);
    });

    it('without it an anonymous socket is refused (4402)', async () => {
      const s = setup({ publicMode: false });
      const anon = await s.connect(null, 'close');
      expect(anon.msgs).toEqual([{ t: 'plan', plan: 'none' }]);
      expect(anon.closed!.code).toBe(4402);
    });

    it('is ignored while token verification is configured (SUPABASE_JWT_SECRET or SUPABASE_URL set), like the web LOCAL_USER', async () => {
      for (const o of [{}, { jwtSecret: null, supabaseUrl: 'https://abc.supabase.co' }]) {
        const s = setup({ publicMode: false, localViewer: 'admin', ...o });
        const anon = await s.connect(null, 'close');
        expect(anon.msgs).toEqual([{ t: 'plan', plan: 'none' }]);
        expect(anon.closed!.code).toBe(4402);
        await gw?.close();
      }
    });

    it('is ignored when NODE_ENV=production', async () => {
      const prev = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        const s = setup({ publicMode: false, localViewer: 'admin', jwtSecret: null });
        const anon = await s.connect(null, 'close');
        expect(anon.msgs).toEqual([{ t: 'plan', plan: 'none' }]);
        expect(anon.closed!.code).toBe(4402);
      } finally {
        if (prev === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = prev;
      }
    });
  });

  it('a callout published while the snapshot is being built is not lost', async () => {
    const late = call('late', NOW, w15);
    let s!: ReturnType<typeof setup>;
    let fired = false;
    s = setup({
      duringResults: () => {
        if (fired) return;
        fired = true;
        s.activeCalls.push({ call: late, public: true, events: [] });
        s.bus.publish({ t: 'callout', call: late, public: true });
      },
    });
    const pro = await s.connect(await token(PRO));
    const snap = pro.of('snapshot')[0]!;
    const seen = snap.calls.some((c) => c.call.id === 'late') || pro.of('callout').some((m) => m.call.id === 'late');
    expect(seen).toBe(true);
  });

  it('re-auth is throttled to once per 5 s; oversized frames close the socket', async () => {
    const s = setup();
    const pro = await s.connect(await token(PRO));
    pro.ws.send(JSON.stringify({ op: 'auth', token: await token(PRO) }));
    pro.ws.send(JSON.stringify({ op: 'auth', token: null }));
    await s.settle(pro);
    expect(pro.of('plan')).toEqual([{ t: 'plan', plan: 'pro' }]); // both ignored
    expect(MAX_PAYLOAD_BYTES).toBe(64 * 1024);
    pro.ws.send('x'.repeat(MAX_PAYLOAD_BYTES + 1));
    await until(() => pro.closed !== null);
    expect(pro.closed!.code).toBe(1009);
  });

  describe('Supabase signing keys: HS256 secret, else the project JWKS (ES256/RS256)', async () => {
    const es = await generateKeyPair('ES256');
    const other = await generateKeyPair('RS256');
    const jwk = { ...(await exportJWK(es.publicKey)), kid: 'k1', alg: 'ES256' };
    const jwks = createLocalJWKSet({ keys: [jwk] });
    const signed = (alg: 'ES256' | 'RS256', key: CryptoKey, kid = 'k1', sub = PRO) =>
      new SignJWT({ role: 'authenticated' }).setProtectedHeader({ alg, kid }).setSubject(sub).setIssuedAt().setExpirationTime('1h').sign(key);

    it('the JWKS URL is <SUPABASE_URL>/auth/v1/.well-known/jwks.json', () => {
      expect(supabaseJwksUrl('https://abc.supabase.co').href).toBe('https://abc.supabase.co/auth/v1/.well-known/jwks.json');
      expect(supabaseJwksUrl('https://abc.supabase.co/').href).toBe('https://abc.supabase.co/auth/v1/.well-known/jwks.json');
    });

    it('an ES256 token signed by a project key is accepted; HS256 still works alongside', async () => {
      const s = setup({ jwks });
      const pro = await s.connect(await signed('ES256', es.privateKey));
      expect(pro.of('plan')).toEqual([{ t: 'plan', plan: 'pro' }]);
      const legacy = await s.connect(await token(PRO));
      expect(legacy.of('plan')).toEqual([{ t: 'plan', plan: 'pro' }]);
    });

    it('JWKS only (no secret): asymmetric tokens work, HS256 tokens are refused', async () => {
      const s = setup({ jwks, jwtSecret: null });
      const pro = await s.connect(await signed('ES256', es.privateKey));
      expect(pro.of('plan')).toEqual([{ t: 'plan', plan: 'pro' }]);
      const hs = await s.connect(await token(PRO), 'close');
      expect(hs.closed!.code).toBe(4401);
    });

    it('an unknown key, or an asymmetric token without a JWKS configured, is refused (4401)', async () => {
      const s = setup({ jwks });
      const forged = await s.connect(await signed('RS256', other.privateKey, 'k1'), 'close');
      expect(forged.closed!.code).toBe(4401);
      await gw?.close();
      const noJwks = setup();
      const es256 = await noJwks.connect(await signed('ES256', es.privateKey), 'close');
      expect(es256.closed!.code).toBe(4401);
    });
  });

  it('no auth within 5s → closed', async () => {
    expect(AUTH_TIMEOUT_MS).toBe(5000);
    const s = setup({ authTimeoutMs: 100 });
    const silent = await s.connect();
    await until(() => silent.closed !== null);
    expect(silent.closed!.code).toBe(4401);
    expect(silent.msgs).toEqual([]);

    const forged = await s.connect();
    forged.ws.send(JSON.stringify({ op: 'auth', token: await token(PRO, 'another-secret-another-secret-123') }));
    await until(() => forged.closed !== null);
    expect(forged.closed!.code).toBe(4401);
    expect(forged.msgs).toEqual([]);
  });
});
