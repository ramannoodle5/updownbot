import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { config } from '@dexup/core';
import { jwtVerify } from 'jose';
import { type WebSocket, WebSocketServer } from 'ws';
import type { ActiveCall, Bus, LiveMessage, Plan, ResultSummary, ServerMessage, WindowInfo } from './bus.ts';

/** A socket must authenticate this soon after connecting, or it is closed (code 4401). */
export const AUTH_TIMEOUT_MS = 5_000;
/** Every authenticated socket's plan is re-read this often. */
export const RECHECK_MS = 60_000;
const RELEASE_EVERY_MS = 1_000;
/** Largest client frame accepted (clients only ever send small auth messages). */
export const MAX_PAYLOAD_BYTES = 64 * 1024;
/** A socket may re-authenticate at most this often. */
const REAUTH_EVERY_MS = 5_000;
const RESULTS_LIMIT = 20;
/** A client this far behind is dropped rather than buffered without limit. */
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;
const CLOSE_AUTH = 4401;
const CLOSE_BAD_REQUEST = 4400;

export interface CallInfo {
  publishedSec: number;
  public: boolean;
}

export interface GatewayDeps {
  bus: Bus;
  port: number;
  host?: string;
  /** Supabase JWT secret (HS256). Unset: every token is rejected; anonymous (`token: null`) still works. */
  jwtSecret: string | undefined;
  /** PUBLIC_MODE: false (paper mode) keeps scans and callouts admin-only. */
  publicMode: boolean;
  adminIds: ReadonlySet<string>;
  /** Dev only: treat anonymous sockets as admins (LOCAL_VIEWER=admin). Ignored when NODE_ENV=production. */
  localViewer?: 'admin' | null;
  planFor(userId: string): Promise<Plan>;
  snapshotState(): { windows: WindowInfo[]; calls: ActiveCall[]; bars1s: SnapshotBars; bars1m: SnapshotBars; healthy: boolean };
  recentResults(opts: { limit: number; publicOnly: boolean; publishedBeforeSec?: number }): Promise<ResultSummary[]>;
  /** Publish time and visibility of a call this process has not seen (e.g. published before a restart). */
  callInfo(callId: string): Promise<CallInfo | null>;
  nowSec?: () => number;
  authTimeoutMs?: number;
  recheckMs?: number;
  log?: (msg: string) => void;
}

type SnapshotBars = Extract<ServerMessage, { t: 'snapshot' }>['bars1s'];

interface Sock {
  ws: WebSocket;
  /** Snapshot sent; live messages flow. */
  ready: boolean;
  userId: string | null;
  plan: Plan;
  admin: boolean;
  authTimer: NodeJS.Timeout | null;
  /** ms timestamp of the last auth message handled. */
  lastAuthMs: number;
}

export { toResultSummary } from './bus.ts';

const errMsg = (err: unknown): string => (err as Error)?.message ?? String(err);

/**
 * WebSocket gateway on `/live`. Plan gating:
 * - admin (ADMIN_USER_IDS): everything, including paper-mode (public=false) callouts;
 * - pro: everything public, live (scans only when PUBLIC_MODE is on);
 * - free / anonymous: bar, window, health live; public callouts and results only once the call
 *   was published freeDelaySec ago; no scan, no events.
 */
export class Gateway {
  private wss: WebSocketServer | null = null;
  private readonly socks = new Set<Sock>();
  /** Calls seen on the bus (publish time, visibility), for gating their events and results. */
  private readonly calls = new Map<string, CallInfo>();
  /** Public callouts/results waiting for the free delay, ordered by release time. */
  private delayed: { releaseSec: number; msg: LiveMessage }[] = [];
  private timers: NodeJS.Timeout[] = [];
  private readonly verifyKey: Uint8Array | null;
  private readonly nowSec: () => number;
  private readonly log: (msg: string) => void;
  private readonly onBus = (msg: LiveMessage): void => this.route(msg);
  private readonly localViewer: boolean;

  constructor(private readonly deps: GatewayDeps) {
    this.nowSec = deps.nowSec ?? (() => Math.floor(Date.now() / 1000));
    this.log = deps.log ?? ((m) => console.log(`[gateway] ${m}`));
    this.localViewer = deps.localViewer === 'admin' && process.env.NODE_ENV !== 'production';
    if (deps.localViewer === 'admin') {
      if (this.localViewer) this.log('LOCAL_VIEWER=admin: anonymous sockets are treated as admin (dev only)');
      else this.log('WARNING: LOCAL_VIEWER is set but NODE_ENV=production: IGNORED. Anonymous sockets stay anonymous.');
    }
    this.verifyKey = deps.jwtSecret ? new TextEncoder().encode(deps.jwtSecret) : null;
    if (!this.verifyKey) this.log('SUPABASE_JWT_SECRET unset: signed-in users are refused, anonymous sockets get the free feed');
  }

  /** Starts listening (idempotent); resolves with the bound port. */
  async start(): Promise<number> {
    if (!this.wss) {
      const wss = new WebSocketServer({
        port: this.deps.port, host: this.deps.host, path: '/live', maxPayload: MAX_PAYLOAD_BYTES,
      });
      this.wss = wss;
      wss.on('connection', (ws) => this.onConnection(ws));
      wss.on('error', (err) => this.log(`server error: ${errMsg(err)}`));
      await once(wss, 'listening');
      this.deps.bus.on('message', this.onBus);
      this.timers.push(
        setInterval(() => this.releaseDue(), RELEASE_EVERY_MS),
        setInterval(() => void this.recheckPlans(), this.deps.recheckMs ?? RECHECK_MS),
      );
      this.log(`listening on :${(wss.address() as AddressInfo).port}/live`);
    }
    return (this.wss.address() as AddressInfo).port;
  }

  async close(): Promise<void> {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.deps.bus.off('message', this.onBus);
    for (const s of this.socks) {
      if (s.authTimer) clearTimeout(s.authTimer);
      s.ws.terminate();
    }
    this.socks.clear();
    const wss = this.wss;
    this.wss = null;
    if (wss) await new Promise<void>((done) => wss.close(() => done()));
  }

  /** Sends free sockets the delayed messages whose time has come. */
  releaseDue(): void {
    const now = this.nowSec();
    const due = this.delayed.filter((d) => d.releaseSec <= now);
    if (!due.length) return;
    this.delayed = this.delayed.filter((d) => d.releaseSec > now);
    for (const d of due) this.broadcast(d.msg, (s) => isFree(s));
  }

  /** Re-reads every signed-in socket's plan; on a change sends `{t:'plan'}` and a fresh snapshot. */
  async recheckPlans(): Promise<void> {
    await Promise.all(
      [...this.socks].map(async (s) => {
        if (!s.ready || !s.userId) return;
        let plan: Plan;
        try {
          plan = await this.deps.planFor(s.userId);
        } catch (err) {
          this.log(`plan recheck failed for ${s.userId}: ${errMsg(err)}`);
          return;
        }
        if (plan === s.plan) return;
        s.plan = plan;
        s.ready = false;
        this.send(s, { t: 'plan', plan });
        await this.sendSnapshot(s);
      }),
    );
  }

  private onConnection(ws: WebSocket): void {
    const s: Sock = { ws, ready: false, userId: null, plan: 'free', admin: false, authTimer: null, lastAuthMs: -Infinity };
    this.socks.add(s);
    s.authTimer = setTimeout(() => ws.close(CLOSE_AUTH, 'auth timeout'), this.deps.authTimeoutMs ?? AUTH_TIMEOUT_MS);
    ws.on('message', (data) => void this.onMessage(s, data.toString()));
    ws.on('close', () => {
      if (s.authTimer) clearTimeout(s.authTimer);
      this.socks.delete(s);
    });
    ws.on('error', (err) => this.log(`socket error: ${errMsg(err)}`));
  }

  private async onMessage(s: Sock, text: string): Promise<void> {
    let msg: { op?: unknown; token?: unknown };
    try {
      msg = JSON.parse(text) as typeof msg;
    } catch {
      return s.ws.close(CLOSE_BAD_REQUEST, 'bad json');
    }
    if (msg?.op !== 'auth') {
      if (!s.userId && !s.ready) s.ws.close(CLOSE_BAD_REQUEST, 'auth first');
      return;
    }
    const nowMs = Date.now();
    if (nowMs - s.lastAuthMs < REAUTH_EVERY_MS) return; // throttled: ignore
    s.lastAuthMs = nowMs;
    if (s.authTimer) clearTimeout(s.authTimer);
    s.authTimer = null;
    let userId: string | null = null;
    if (msg.token !== null) {
      userId = typeof msg.token === 'string' ? await this.verify(msg.token) : null;
      if (!userId) return s.ws.close(CLOSE_AUTH, 'invalid token');
    }
    let plan: Plan = 'free';
    if (userId) {
      try {
        plan = await this.deps.planFor(userId);
      } catch (err) {
        this.log(`planFor ${userId} failed, treating as free: ${errMsg(err)}`);
      }
    }
    s.userId = userId;
    s.plan = plan;
    s.admin = userId !== null && this.deps.adminIds.has(userId);
    if (userId === null && this.localViewer) {
      // The web has no admin hint for a guest socket, so 'pro' is what tells the dashboard to show the full view.
      s.admin = true;
      s.plan = plan = 'pro';
    }
    s.ready = false;
    this.send(s, { t: 'plan', plan });
    await this.sendSnapshot(s);
  }

  private async verify(token: string): Promise<string | null> {
    if (!this.verifyKey) return null;
    try {
      const { payload } = await jwtVerify(token, this.verifyKey, { algorithms: ['HS256'] });
      return typeof payload.sub === 'string' && payload.sub ? payload.sub : null;
    } catch {
      return null;
    }
  }

  private async sendSnapshot(s: Sock): Promise<void> {
    try {
      const free = isFree(s);
      const results = await this.deps.recentResults({
        limit: RESULTS_LIMIT,
        publicOnly: !s.admin,
        ...(free ? { publishedBeforeSec: this.nowSec() - config.freeDelaySec } : {}),
      });
      // In-memory state is read after the only await, and the socket goes live in the same
      // synchronous step, so no live message can fall between the snapshot and going live.
      const now = this.nowSec();
      const st = this.deps.snapshotState();
      // Free sockets never get events live, so a snapshot does not carry them either.
      const calls = st.calls
        .filter((c) => s.admin || (c.public && (!free || c.call.publishedSec <= now - config.freeDelaySec)))
        .map((c) => (free ? { ...c, events: [] } : c));
      for (const c of st.calls) this.calls.set(c.call.id, { publishedSec: c.call.publishedSec, public: c.public });
      this.send(s, {
        t: 'snapshot', windows: st.windows, calls, bars1s: st.bars1s, bars1m: st.bars1m, results, healthy: st.healthy,
      });
      s.ready = true;
    } catch (err) {
      this.log(`snapshot failed: ${errMsg(err)}`);
      s.ws.close(1011, 'snapshot failed');
    }
  }

  private route(msg: LiveMessage): void {
    switch (msg.t) {
      case 'bar':
      case 'window':
      case 'health':
        return this.broadcast(msg, () => true);
      case 'scan':
        return this.broadcast(msg, (s) => s.admin || (this.deps.publicMode && s.plan === 'pro'));
      case 'callout': {
        const info = { publishedSec: msg.call.publishedSec, public: msg.public };
        this.calls.set(msg.call.id, info);
        this.prune();
        this.broadcast(msg, (s) => s.admin || (info.public && s.plan === 'pro'));
        if (info.public) this.hold(info, msg);
        return;
      }
      case 'event':
      case 'result':
        void this.routeForCall(msg);
        return;
    }
  }

  private async routeForCall(msg: Extract<LiveMessage, { t: 'event' | 'result' }>): Promise<void> {
    let info = this.calls.get(msg.callId) ?? null;
    if (!info) {
      try {
        info = await this.deps.callInfo(msg.callId);
      } catch (err) {
        this.log(`callInfo ${msg.callId}: ${errMsg(err)}`);
      }
    }
    if (!info) {
      this.log(`${msg.t} for unknown call ${msg.callId}: admins only`);
      return this.broadcast(msg, (s) => s.admin);
    }
    const pub = info.public;
    this.broadcast(msg, (s) => s.admin || (pub && s.plan === 'pro'));
    if (msg.t === 'result' && pub) this.hold(info, msg);
  }

  /** Queues a message for free sockets until the call is freeDelaySec old. */
  private hold(info: CallInfo, msg: LiveMessage): void {
    const releaseSec = info.publishedSec + config.freeDelaySec;
    if (releaseSec <= this.nowSec()) return this.broadcast(msg, (s) => isFree(s));
    this.delayed.push({ releaseSec, msg });
  }

  /** Forgets calls older than a day (their results have long been routed). */
  private prune(): void {
    const cutoff = this.nowSec() - 86_400;
    for (const [id, c] of this.calls) if (c.publishedSec < cutoff) this.calls.delete(id);
  }

  private broadcast(msg: ServerMessage, allow: (s: Sock) => boolean): void {
    let text: string | null = null;
    for (const s of this.socks) {
      if (!s.ready || !allow(s)) continue;
      text ??= JSON.stringify(msg);
      this.sendText(s, text);
    }
  }

  private send(s: Sock, msg: ServerMessage): void {
    this.sendText(s, JSON.stringify(msg));
  }

  private sendText(s: Sock, text: string): void {
    if (s.ws.readyState !== s.ws.OPEN) return;
    if (s.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      this.log('dropping a slow client');
      s.ws.terminate(); // close() would queue behind the backlog
      return;
    }
    s.ws.send(text);
  }
}

function isFree(s: Sock): boolean {
  return !s.admin && s.plan !== 'pro';
}
