import type { PublishedCall } from '@dexup/core';
import { sendNotification } from 'web-push';
import type { Plan } from './bus.ts';

export interface PushPayload {
  title: string;
  body: string;
  url: string;
}

export interface PushSubscriptionKeys {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface PushTarget extends PushSubscriptionKeys {
  aPlusOnly: boolean;
  /** The user's burst slider: 5m burst calls smaller than this are not pushed (absent: all). */
  minBurst?: number;
  userId: string;
  /** Effective plan now (lapsed pro counts as free). */
  plan: Plan;
}

/** Delivers one payload; throws an error with `statusCode` on a push-service rejection. */
export type PushSend = (sub: PushSubscriptionKeys, payload: string) => Promise<void>;

export interface Vapid {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export interface PushDeps {
  targets(): Promise<PushTarget[]>;
  deleteSubscription(endpoint: string): Promise<void>;
  send: PushSend;
  adminIds: ReadonlySet<string>;
  /** PUBLIC_MODE: false keeps every push admin-only (paper mode). */
  publicMode: boolean;
  nowSec?: () => number;
  log?: (msg: string) => void;
}

/** Pushes are useless once the window is over; let the push service drop them after this. */
const TTL_SEC = 300;
const KEEP_CALLS = 50;

const cents = (price: number): string => `${Math.round(price * 100)}¢`;
/** Rounds down, so "worth it up to" never overstates the limit (float error tolerated: 0.57 → 57¢). */
const centsFloor = (price: number): string => `${Math.floor(price * 100 + 1e-9)}¢`;
const pct = (p: number): string => `${Math.round(p * 100)}%`;
const mss = (sec: number): string => {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
/** A call passes a burst slider when it has no burst size (a model call) or is at least that big. */
export function burstShown(call: Pick<PublishedCall, 'burstZ'>, minBurst: number | undefined): boolean {
  return call.burstZ == null || minBurst === undefined || call.burstZ + 1e-9 >= minBurst;
}

const label = (call: PublishedCall): string => `BTC ${call.window.kind}`;
const appUrl = (call: PublishedCall): string => `/app?m=${call.window.kind}`;

/** `▲ UP · A+ · BTC 5m` / `Win chance 72% · worth it up to 64¢ · 3:52 left`. */
export function calloutPayload(call: PublishedCall, nowSec: number): PushPayload {
  const arrow = call.direction === 'UP' ? '▲' : '▼';
  return {
    title: `${arrow} ${call.direction} · ${call.grade} · ${label(call)}`,
    body: `Win chance ${pct(call.p)} · worth it up to ${centsFloor(call.maxPrice)} · ${mss(call.window.end - nowSec)} left`,
    url: appUrl(call),
  };
}

export function eventPayload(call: PublishedCall, type: 'LOCK_IN' | 'EXIT', value: number): PushPayload {
  if (type === 'EXIT') {
    const at = value > 0 ? ` at about ${cents(value)}` : '';
    return { title: `SELL ${label(call)} ${call.direction} now${at}`, body: 'Bitcoin turned hard against the call: get out early.', url: appUrl(call) };
  }
  return { title: `⚡ ${label(call)} ${call.direction} is at ${cents(value)}. On track: hold for $1 at the close`, body: '', url: appUrl(call) };
}

/** VAPID keys from env, or null (push disabled) unless all three are set. */
export function vapidFromEnv(env: Record<string, string | undefined> = process.env): Vapid | null {
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = env;
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY || !VAPID_SUBJECT) return null;
  return { publicKey: VAPID_PUBLIC_KEY, privateKey: VAPID_PRIVATE_KEY, subject: VAPID_SUBJECT };
}

/** The real sender, via the `web-push` library. */
export function webPushSend(vapid: Vapid): PushSend {
  return async (sub, payload) => {
    await sendNotification(sub, payload, { vapidDetails: vapid, TTL: TTL_SEC, urgency: 'high' });
  };
}

const errMsg = (err: unknown): string => (err as Error)?.message ?? String(err);

/**
 * Web push for callouts, warnings and lock-in nudges. Recipients: Pro users (admins too); in paper
 * mode admins only. `a_plus_only` subscriptions get only A+ calls and their events. Subscriptions
 * the push service reports gone (404/410) are deleted. Never throws.
 */
export class Push {
  private readonly calls = new Map<string, PublishedCall>();
  private readonly nowSec: () => number;
  private readonly log: (msg: string) => void;

  constructor(private readonly deps: PushDeps) {
    this.nowSec = deps.nowSec ?? (() => Math.floor(Date.now() / 1000));
    this.log = deps.log ?? ((m) => console.log(`[push] ${m}`));
  }

  async sendCalloutPush(call: PublishedCall): Promise<void> {
    this.remember(call);
    await this.deliver(call, calloutPayload(call, this.nowSec()));
  }

  /** Knows a call for its later events without pushing it (a call resumed after a restart). */
  remember(call: PublishedCall): void {
    this.calls.set(call.id, call);
    if (this.calls.size > KEEP_CALLS) this.calls.delete(this.calls.keys().next().value!);
  }

  async sendEventPush(callId: string, type: 'LOCK_IN' | 'EXIT', value: number): Promise<void> {
    const call = this.calls.get(callId);
    if (!call) {
      this.log(`${type} for unknown call ${callId}: not pushed`);
      return;
    }
    await this.deliver(call, eventPayload(call, type, value));
  }

  private async deliver(call: PublishedCall, payload: PushPayload): Promise<void> {
    let targets: PushTarget[];
    try {
      targets = await this.deps.targets();
    } catch (err) {
      this.log(`subscriptions lookup failed: ${errMsg(err)}`);
      return;
    }
    const recipients = targets.filter((t) => {
      const admin = this.deps.adminIds.has(t.userId);
      if (!admin && !(this.deps.publicMode && t.plan === 'pro')) return false;
      if (!burstShown(call, t.minBurst)) return false;
      return !t.aPlusOnly || call.grade === 'A+';
    });
    const text = JSON.stringify(payload);
    await Promise.all(recipients.map((t) => this.sendOne(t, text)));
  }

  private async sendOne(t: PushTarget, text: string): Promise<void> {
    try {
      await this.deps.send({ endpoint: t.endpoint, keys: t.keys }, text);
    } catch (err) {
      const code = (err as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) {
        try {
          await this.deps.deleteSubscription(t.endpoint);
        } catch (e) {
          this.log(`delete subscription failed: ${errMsg(e)}`);
        }
        return;
      }
      this.log(`send failed (${code ?? 'no status'}): ${errMsg(err)}`);
    }
  }
}
