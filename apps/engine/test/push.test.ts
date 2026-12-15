import type { PublishedCall } from '@dexup/core';
import { describe, expect, it } from 'vitest';
import {
  type PushPayload, type PushTarget, Push, calloutPayload, eventPayload, vapidFromEnv,
} from '../src/push.ts';

const START = 1_800_000_000;
const call = (over: Partial<PublishedCall> = {}): PublishedCall => ({
  id: `btc-updown-5m-${START}`,
  window: { kind: '5m', start: START, end: START + 300, slug: `btc-updown-5m-${START}` },
  publishedSec: START + 68, direction: 'UP', grade: 'A+', p: 0.72, agree: 24, reasons: [],
  askAtPublish: 0.55, maxPrice: 0.64, edge: 0.15, priceToBeat: 100_000, modelVersion: 'v0', votes: {},
  ...over,
});

const target = (userId: string, plan: 'free' | 'pro', aPlusOnly = false): PushTarget => ({
  endpoint: `https://push.example/${userId}`, keys: { p256dh: 'k', auth: 'a' }, aPlusOnly, userId, plan,
});

function setup(targets: PushTarget[], opts: { publicMode?: boolean; fail?: Record<string, number> } = {}) {
  const sent: { endpoint: string; payload: PushPayload }[] = [];
  const deleted: string[] = [];
  const logs: string[] = [];
  const push = new Push({
    targets: async () => targets,
    deleteSubscription: async (endpoint) => void deleted.push(endpoint),
    send: async (sub, payload) => {
      const code = opts.fail?.[sub.endpoint];
      if (code) throw Object.assign(new Error(`push service ${code}`), { statusCode: code });
      sent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) });
    },
    adminIds: new Set(['admin']),
    publicMode: opts.publicMode ?? true,
    nowSec: () => START + 68,
    log: (m) => void logs.push(m),
  });
  return { push, sent, deleted, logs, to: () => sent.map((s) => s.endpoint.split('/').pop()) };
}

describe('push', () => {
  it('payload text matches spec format', () => {
    expect(calloutPayload(call(), START + 68)).toEqual({
      title: '▲ UP · A+ · BTC 5m',
      body: 'Win chance 72% · worth it up to 64¢ · 3:52 left',
      url: '/app?m=5m',
    });
    const down = call({
      direction: 'DOWN', grade: 'B', p: 0.6, maxPrice: 0.5099,
      window: { kind: '15m', start: START, end: START + 900, slug: 's' },
    });
    expect(calloutPayload(down, START + 5)).toEqual({
      title: '▼ DOWN · B · BTC 15m',
      body: 'Win chance 60% · worth it up to 50¢ · 14:55 left',
      url: '/app?m=15m',
    });
    // "worth it up to" never rounds up: 0.645 → 64¢, and 0.57 stays 57¢ despite float error.
    expect(calloutPayload(call({ maxPrice: 0.645 }), START + 68).body).toContain('worth it up to 64¢');
    expect(calloutPayload(call({ maxPrice: 0.6499 }), START + 68).body).toContain('worth it up to 64¢');
    expect(calloutPayload(call({ maxPrice: 0.57 }), START + 68).body).toContain('worth it up to 57¢');
    expect(eventPayload(call(), 'LOCK_IN', 0.912).title).toBe('⚡ BTC 5m UP is at 91¢. On track: hold for $1 at the close');
    expect(eventPayload(call(), 'LOCK_IN', 0.912).url).toBe('/app?m=5m');
  });

  it('EXIT: a SELL alert with the bid (none when it is unknown)', () => {
    expect(eventPayload(call(), 'EXIT', 0.41)).toEqual({
      title: 'SELL BTC 5m UP now at about 41¢', body: 'Bitcoin turned hard against the call: get out early.', url: '/app?m=5m',
    });
    expect(eventPayload(call(), 'EXIT', 0).title).toBe('SELL BTC 5m UP now');
  });

  it('the burst slider: a 5m burst call is pushed only to subscriptions whose minimum it meets', async () => {
    const s = setup([{ ...target('low', 'pro'), minBurst: 1 }, { ...target('high', 'pro'), minBurst: 2.5 }, target('old', 'pro')]);
    await s.push.sendCalloutPush(call({ burstZ: 1.6 }));
    expect(s.to()).toEqual(['low', 'old']);
    const big = setup([{ ...target('high', 'pro'), minBurst: 2.5 }]);
    await big.push.sendCalloutPush(call({ burstZ: 2.5 }));
    expect(big.to()).toEqual(['high']);
    // A call without a burst size (15m, model calls) ignores the slider.
    const model = setup([{ ...target('high', 'pro'), minBurst: 2.5 }]);
    await model.push.sendCalloutPush(call({ burstZ: null }));
    expect(model.to()).toEqual(['high']);
  });

  it('pro-only recipients', async () => {
    const s = setup([target('pro1', 'pro'), target('free1', 'free'), target('admin', 'free'), target('pro2', 'pro')]);
    await s.push.sendCalloutPush(call());
    expect(s.to()).toEqual(['pro1', 'admin', 'pro2']);
    expect(s.sent[0]!.payload.title).toBe('▲ UP · A+ · BTC 5m');

    // Paper mode: admins only.
    const paper = setup([target('pro1', 'pro'), target('admin', 'free')], { publicMode: false });
    await paper.push.sendCalloutPush(call());
    expect(paper.to()).toEqual(['admin']);
  });

  it('a_plus_only filters a B call', async () => {
    const s = setup([target('picky', 'pro', true), target('all', 'pro')]);
    await s.push.sendCalloutPush(call({ grade: 'B' }));
    expect(s.to()).toEqual(['all']);
    await s.push.sendEventPush(call({ grade: 'B' }).id, 'LOCK_IN', 0.91);
    expect(s.to()).toEqual(['all', 'all']);
    expect(s.sent[1]!.payload.title).toBe('⚡ BTC 5m UP is at 91¢. On track: hold for $1 at the close');
    await s.push.sendCalloutPush(call({ id: 'x', grade: 'A+' }));
    expect(s.to().slice(2)).toEqual(['picky', 'all']);
  });

  it('410 deletes subscription', async () => {
    const s = setup([target('gone', 'pro'), target('missing', 'pro'), target('flaky', 'pro'), target('ok', 'pro')], {
      fail: { 'https://push.example/gone': 410, 'https://push.example/missing': 404, 'https://push.example/flaky': 500 },
    });
    await s.push.sendCalloutPush(call());
    expect(s.deleted).toEqual(['https://push.example/gone', 'https://push.example/missing']);
    expect(s.to()).toEqual(['ok']);
    expect(s.logs.some((l) => /500/.test(l))).toBe(true);
  });

  it('events for unknown calls are skipped; VAPID config from env', async () => {
    const s = setup([target('pro1', 'pro')]);
    await s.push.sendEventPush('never-seen', 'LOCK_IN', 0.93);
    expect(s.sent).toEqual([]);
    // A call resumed after a restart is remembered without pushing it again.
    s.push.remember(call({ id: 'resumed' }));
    expect(s.sent).toEqual([]);
    await s.push.sendEventPush('resumed', 'LOCK_IN', 0.93);
    expect(s.sent.map((x) => x.payload.title)).toEqual(['⚡ BTC 5m UP is at 93¢. On track: hold for $1 at the close']);
    expect(vapidFromEnv({})).toBeNull();
    expect(vapidFromEnv({ VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv' })).toBeNull();
    expect(vapidFromEnv({ VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv', VAPID_SUBJECT: 'mailto:x@y.z' })).toEqual({
      publicKey: 'pub', privateKey: 'priv', subject: 'mailto:x@y.z',
    });
  });
});
