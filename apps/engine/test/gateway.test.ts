import type { Bar, PublishedCall } from '@dexup/core';
import { SignJWT } from 'jose';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { Bus, type ActiveCall, type Plan, type ResultSummary, type ServerMessage } from '../src/bus.ts';
import { AUTH_TIMEOUT_MS, Gateway, MAX_PAYLOAD_BYTES, RECHECK_MS } from '../src/gateway.ts';

const SECRET = 'test-secret-at-least-32-bytes-long!!';
const NOW = 1_800_000_000;
const PRO = '11111111-1111-1111-1111-111111111111';
const FREE = '22222222-2222-2222-2222-222222222222';
const ADMIN = '33333333-3333-3333-3333-333333333333';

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

function setup(opts: { authTimeoutMs?: number; publicMode?: boolean; localViewer?: 'admin' | null; duringResults?: () => void } = {}) {
  const bus = new Bus();
  const plans = new Map<string, Plan>([[PRO, 'pro'], [FREE, 'free'], [ADMIN, 'free']]);
  let now = NOW;
  const resultQueries: unknown[] = [];
  const known = new Map<string, { publishedSec: number; public: boolean }>();
  const activeCall = call(w5.slug, NOW - 50);
  const activeCalls: ActiveCall[] = [{ call: activeCall, public: true, events: [{ type: 'WARNING', value: 0.42, ts: NOW - 20 }] }];
  const health = { healthy: true };
  gw = new Gateway({
    bus,
    port: 0,
    host: '127.0.0.1',
    jwtSecret: SECRET,
    publicMode: opts.publicMode ?? true,
    adminIds: new Set([ADMIN]),
    localViewer: opts.localViewer,
    planFor: async (id) => plans.get(id) ?? 'free',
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
  const connect = async (auth?: string | null): Promise<Client> => {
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
      await c.waitFor('snapshot');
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

describe('Gateway', () => {
  it('snapshot on connect', async () => {
    const s = setup();
    const pro = await s.connect(await token(PRO));
    expect(pro.msgs[0]).toEqual({ t: 'plan', plan: 'pro' });
    const snap = await pro.waitFor('snapshot');
    expect(snap.windows.map((w) => w.window.kind)).toEqual(['5m', '15m']);
    expect(snap.windows[0]!.priceToBeat).toBe(100_000);
    expect(snap.calls).toEqual([{ call: s.activeCall, public: true, events: [{ type: 'WARNING', value: 0.42, ts: NOW - 20 }] }]);
    expect(snap.healthy).toBe(true);
    expect(snap.bars1s).toHaveLength(900);
    expect(snap.bars1m).toHaveLength(300);
    expect(snap.results.map((r) => r.id)).toEqual(['old-win']);
    expect(s.resultQueries.at(-1)).toEqual({ limit: 20, publicOnly: true });

    // Free and anonymous sockets: the active call is too recent; results only from 15+ min ago.
    for (const auth of [await token(FREE), null]) {
      const free = await s.connect(auth);
      expect(free.msgs[0]).toEqual({ t: 'plan', plan: 'free' });
      expect((await free.waitFor('snapshot')).calls).toEqual([]);
      expect(s.resultQueries.at(-1)).toEqual({ limit: 20, publicOnly: true, publishedBeforeSec: NOW - 900 });
    }
  });

  it('pro gets live callout; free does not get live callout but gets it after 900s', async () => {
    const s = setup();
    const pro = await s.connect(await token(PRO));
    const free = await s.connect(await token(FREE));
    const c = call('c1', NOW);
    s.bus.publish({ t: 'callout', call: c, public: true });
    s.bus.publish({ t: 'scan', kind: '5m', agree: 20, total: 31, direction: 'UP', grade: 'A', askUp: 0.55, askDown: 0.47 });
    s.bus.publish({ t: 'event', callId: 'c1', type: 'WARNING', value: 0.4 });
    s.bus.publish({ t: 'bar', kind: '1s', bar: bar(NOW) });
    await s.settle(pro, free);
    expect(pro.of('callout')).toEqual([{ t: 'callout', call: c, public: true }]);
    expect(pro.of('scan')).toHaveLength(1);
    expect(pro.of('event')).toHaveLength(1);
    expect(free.of('callout')).toEqual([]);
    expect(free.of('scan')).toEqual([]);
    expect(free.of('event')).toEqual([]);
    expect(free.of('bar')).toHaveLength(1);

    // The result arrives before the 15 minutes are up: pro live, free held.
    s.bus.publish({ t: 'result', callId: 'c1', outcome: 'WIN' });
    await s.settle(pro, free);
    expect(pro.of('result')).toHaveLength(1);
    expect(free.of('result')).toEqual([]);

    s.setNow(NOW + 899);
    gw!.releaseDue();
    await s.settle(pro, free);
    expect(free.of('callout')).toEqual([]);

    s.setNow(NOW + 900);
    gw!.releaseDue();
    await free.waitFor('callout');
    await free.waitFor('result');
    expect(free.of('callout')).toEqual([{ t: 'callout', call: c, public: true }]);
    expect(free.of('result')).toEqual([{ t: 'result', callId: 'c1', outcome: 'WIN' }]);
    await s.settle(pro, free);
    expect(pro.of('callout')).toHaveLength(1); // pro is not sent the delayed copy
  });

  it('paper-mode callout reaches admin only', async () => {
    const s = setup();
    const admin = await s.connect(await token(ADMIN));
    const pro = await s.connect(await token(PRO));
    const free = await s.connect(await token(FREE));
    const c = call('paper', NOW);
    s.bus.publish({ t: 'callout', call: c, public: false });
    s.bus.publish({ t: 'event', callId: 'paper', type: 'LOCK_IN', value: 0.91 });
    s.bus.publish({ t: 'result', callId: 'paper', outcome: 'LOSS' });
    await s.settle(admin, pro, free);
    expect(admin.of('callout')).toEqual([{ t: 'callout', call: c, public: false }]);
    expect(admin.of('event')).toHaveLength(1);
    expect(admin.of('result')).toHaveLength(1);
    s.setNow(NOW + 10_000);
    gw!.releaseDue();
    await s.settle(admin, pro, free);
    for (const c2 of [pro, free]) {
      expect(c2.of('callout')).toEqual([]);
      expect(c2.of('event')).toEqual([]);
      expect(c2.of('result')).toEqual([]);
    }
    // Admin snapshots ask for every result, public or not.
    await s.connect(await token(ADMIN));
    expect(s.resultQueries.at(-1)).toEqual({ limit: 20, publicOnly: false });
  });

  it('result for a call published before this process started is gated via the database', async () => {
    const s = setup();
    s.known.set('older', { publishedSec: NOW - 100, public: true });
    const pro = await s.connect(await token(PRO));
    const free = await s.connect(await token(FREE));
    s.bus.publish({ t: 'result', callId: 'older', outcome: 'LOSS' });
    s.bus.publish({ t: 'result', callId: 'unknown', outcome: 'WIN' });
    await pro.waitFor('result');
    await s.settle(pro, free);
    expect(pro.of('result').map((m) => m.callId)).toEqual(['older']);
    s.setNow(NOW + 800);
    gw!.releaseDue();
    await free.waitFor('result');
    expect(free.of('result').map((m) => m.callId)).toEqual(['older']);
  });

  it('downgrade on lapse', async () => {
    const s = setup();
    expect(RECHECK_MS).toBe(60_000);
    const pro = await s.connect(await token(PRO));
    s.plans.set(PRO, 'free');
    await gw!.recheckPlans();
    await pro.waitFor('plan', (m) => m.plan === 'free');
    expect(pro.of('snapshot')).toHaveLength(2); // a fresh snapshot follows the plan change
    s.bus.publish({ t: 'callout', call: call('after', NOW), public: true });
    s.bus.publish({ t: 'scan', kind: '5m', agree: 20, total: 31, direction: 'UP', grade: 'A', askUp: 0.55, askDown: 0.47 });
    await s.settle(pro);
    expect(pro.of('callout')).toEqual([]);
    expect(pro.of('scan')).toEqual([]);
    // No change → no message.
    await gw!.recheckPlans();
    await s.settle(pro);
    expect(pro.of('plan')).toHaveLength(2);
  });

  it('snapshot carries feed health', async () => {
    const s = setup();
    s.health.healthy = false;
    const free = await s.connect(null);
    expect((await free.waitFor('snapshot')).healthy).toBe(false);
  });

  it('snapshot: recently ended calls are gated like active ones; free sockets get no events', async () => {
    const s = setup();
    const w0 = { kind: '5m' as const, start: NOW - 1260, end: NOW - 960, slug: `btc-updown-5m-${NOW - 1260}` };
    const ended = call(w0.slug, NOW - 1250, w0); // ended, unresolved, published 1250 s ago (past the free delay)
    const paper = call('paper-ended', NOW - 1250, { ...w0, slug: 'paper-ended' });
    s.activeCalls.push(
      { call: ended, public: true, events: [{ type: 'LOCK_IN', value: 0.93, ts: NOW - 1000 }] },
      { call: paper, public: false, events: [] },
    );
    const pro = await s.connect(await token(PRO));
    const free = await s.connect(await token(FREE));
    const admin = await s.connect(await token(ADMIN));
    const ids = (c: Client) => c.of('snapshot')[0]!.calls.map((x) => x.call.id);
    expect(ids(pro)).toEqual([s.activeCall.id, ended.id]);
    expect(ids(free)).toEqual([ended.id]); // the active call is too recent for free
    expect(ids(admin)).toEqual([s.activeCall.id, ended.id, paper.id]);
    expect(pro.of('snapshot')[0]!.calls[1]!.events).toEqual([{ type: 'LOCK_IN', value: 0.93, ts: NOW - 1000 }]);
    expect(free.of('snapshot')[0]!.calls[0]!.events).toEqual([]);
    // Their results now reach the browser like any other known call.
    s.bus.publish({ t: 'result', callId: ended.id, outcome: 'WIN' });
    await s.settle(pro, free);
    expect(pro.of('result')).toEqual([{ t: 'result', callId: ended.id, outcome: 'WIN' }]);
    expect(free.of('result')).toEqual([{ t: 'result', callId: ended.id, outcome: 'WIN' }]);
  });

  it('pro scan includes asks; free scan absent', async () => {
    const s = setup();
    const pro = await s.connect(await token(PRO));
    const free = await s.connect(await token(FREE));
    const anon = await s.connect(null);
    s.bus.publish({ t: 'scan', kind: '15m', agree: 18, total: 31, direction: 'DOWN', grade: 'B', askUp: 0.41, askDown: 0.6 });
    s.bus.publish({ t: 'scan', kind: '5m', agree: 12, total: 31, direction: 'UP', grade: 'C', askUp: null, askDown: null });
    await s.settle(pro, free, anon);
    expect(pro.of('scan')).toEqual([
      { t: 'scan', kind: '15m', agree: 18, total: 31, direction: 'DOWN', grade: 'B', askUp: 0.41, askDown: 0.6 },
      { t: 'scan', kind: '5m', agree: 12, total: 31, direction: 'UP', grade: 'C', askUp: null, askDown: null },
    ]);
    expect(free.of('scan')).toEqual([]);
    expect(anon.of('scan')).toEqual([]);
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
      const s = setup({ publicMode: false, localViewer: 'admin' });
      const anon = await s.connect(null);
      publishBoth(s);
      await s.settle(anon);
      expect(anon.of('plan')).toEqual([{ t: 'plan', plan: 'pro' }]);
      expect(anon.of('callout')).toHaveLength(1);
      expect(anon.of('scan')).toHaveLength(1);
    });

    it('without it an anonymous socket gets neither', async () => {
      const s = setup({ publicMode: false });
      const anon = await s.connect(null);
      publishBoth(s);
      await s.settle(anon);
      expect(anon.of('plan')).toEqual([{ t: 'plan', plan: 'free' }]);
      expect(anon.of('callout')).toEqual([]);
      expect(anon.of('scan')).toEqual([]);
    });

    it('is ignored when NODE_ENV=production', async () => {
      const prev = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        const s = setup({ publicMode: false, localViewer: 'admin' });
        const anon = await s.connect(null);
        publishBoth(s);
        await s.settle(anon);
        expect(anon.of('plan')).toEqual([{ t: 'plan', plan: 'free' }]);
        expect(anon.of('callout')).toEqual([]);
        expect(anon.of('scan')).toEqual([]);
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
