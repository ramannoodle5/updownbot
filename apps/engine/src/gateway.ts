import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { type WebSocket, WebSocketServer } from 'ws';
import type { ActiveCall, Bus, LiveMessage, Plan, ResultSummary, ServerMessage, WindowInfo } from './bus.ts';

/** A socket must authenticate this soon after connecting, or it is closed (code 4401). */
export const AUTH_TIMEOUT_MS = 5_000;
/** Every authenticated socket's plan is re-read this often. */
export const RECHECK_MS = 60_000;
/** Largest client frame accepted (clients only ever send small auth messages). */
export const MAX_PAYLOAD_BYTES = 64 * 1024;
/** A socket may re-authenticate at most this often. */
const REAUTH_EVERY_MS = 5_000;
/** Settled results sent in a snapshot, per market (the dashboard's "Recent" row shows 25). */
export const RESULTS_PER_MARKET = 25;
/** A client this far behind is dropped rather than buffered without limit. */
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;
const CLOSE_AUTH = 4401;
const CLOSE_BAD_REQUEST = 4400;
/** Closed because the user has no active Pro subscription (DexUp is paid only; there is no free feed). */
export const CLOSE_SUBSCRIPTION_REQUIRED = 4402;
/** Closed because the plan could not be read; the client may retry. */
const CLOSE_PLAN_LOOKUP_FAILED = 1011;

type ScanMessage = Extract<LiveMessage, { t: 'scan' }>;

/**
 * A scan as a Pro socket may see it. C/D reads are internal only, on the wire too: a read below B
 * goes out as grade 'C' (a D is never named) without its win chance (`p`, `pUp`). While warming no
 * win chance goes out either, even for an A+/A/B read (no call can be made from it). The lean,
 * the agree count, the asks and the warm-up progress stay. Admins get the scan unchanged.
 */
export function proScan(msg: ScanMessage): ScanMessage {
  const shown = msg.grade === 'A+' || msg.grade === 'A' || msg.grade === 'B';
  if (shown && !msg.warming) return msg;
  const { p: _p, pUp: _pUp, ...rest } = msg;
  return shown ? rest : { ...rest, grade: 'C' };
}

/** Sent right before a 4402 close. bus.ts's Plan has no 'none', so the gateway adds this frame itself. */
type NoPlanMessage = { t: 'plan'; plan: 'none' };
type OutMessage = ServerMessage | NoPlanMessage;

export interface CallInfo {
  publishedSec: number;
  public: boolean;
}

export interface GatewayDeps {
  bus: Bus;
  port: number;
  host?: string;
  /** Supabase JWT secret (HS256 tokens: the legacy secret or a shared-secret key). */
  jwtSecret: string | undefined;
  /**
   * Supabase project URL (SUPABASE_URL): ES256/RS256 tokens are verified against its JWKS
   * (`/auth/v1/.well-known/jwks.json`, fetched and cached by jose). Neither this nor jwtSecret:
   * every token is refused.
   */
  supabaseUrl?: string;
  /** Overrides the key set built from supabaseUrl (tests). */
  jwks?: JWTVerifyGetKey;
  /** PUBLIC_MODE: false (paper mode) keeps scans and callouts admin-only. */
  publicMode: boolean;
  adminIds: ReadonlySet<string>;
  /**
   * Dev only: treat anonymous sockets as admins (LOCAL_VIEWER=admin). Ignored when NODE_ENV=production
   * or when token verification is configured (jwtSecret or supabaseUrl), as the web's LOCAL_USER is.
   */
  localViewer?: 'admin' | null;
  planFor(userId: string): Promise<Plan>;
  snapshotState(): { windows: WindowInfo[]; calls: ActiveCall[]; bars1s: SnapshotBars; bars1m: SnapshotBars; healthy: boolean };
  recentResults(opts: { limit: number; publicOnly: boolean; publishedBeforeSec?: number; kind?: '5m' | '15m' }): Promise<ResultSummary[]>;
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

/** The project's signing keys: `<SUPABASE_URL>/auth/v1/.well-known/jwks.json`. */
export function supabaseJwksUrl(supabaseUrl: string): URL {
  return new URL('auth/v1/.well-known/jwks.json', supabaseUrl.endsWith('/') ? supabaseUrl : `${supabaseUrl}/`);
}

const ASYMMETRIC = ['ES256', 'RS256'];

/**
 * WebSocket gateway on `/live`. DexUp is paid only:
 * - admin (ADMIN_USER_IDS): everything, including paper-mode (public=false) callouts; no subscription needed;
 * - pro: everything public, live (scans only when PUBLIC_MODE is on);
 * - anyone else (signed in without Pro, or anonymous): `{t:'plan', plan:'none'}`, then closed with 4402.
 *   There is no free tier and no delayed feed. LOCAL_VIEWER=admin (dev only) makes anonymous sockets admins.
 */
export class Gateway {
  private wss: WebSocketServer | null = null;
  private readonly socks = new Set<Sock>();
  /** Calls seen on the bus (publish time, visibility), for gating their events and results. */
  private readonly calls = new Map<string, CallInfo>();
  private timers: NodeJS.Timeout[] = [];
  private readonly verifyKey: Uint8Array | null;
  private readonly jwks: JWTVerifyGetKey | null;
  private readonly nowSec: () => number;
  private readonly log: (msg: string) => void;
  private readonly onBus = (msg: LiveMessage): void => this.route(msg);
  private readonly localViewer: boolean;

  constructor(private readonly deps: GatewayDeps) {
    this.nowSec = deps.nowSec ?? (() => Math.floor(Date.now() / 1000));
    this.log = deps.log ?? ((m) => console.log(`[gateway] ${m}`));
    this.verifyKey = deps.jwtSecret ? new TextEncoder().encode(deps.jwtSecret) : null;
    this.jwks = deps.jwks ?? (deps.supabaseUrl ? createRemoteJWKSet(supabaseJwksUrl(deps.supabaseUrl)) : null);
    const authConfigured = !!deps.jwtSecret || !!deps.supabaseUrl || !!deps.jwks;
    const production = process.env.NODE_ENV === 'production';
    this.localViewer = deps.localViewer === 'admin' && !production && !authConfigured;
    if (deps.localViewer === 'admin') {
      if (this.localViewer) this.log('LOCAL_VIEWER=admin: anonymous sockets are treated as admin (dev only)');
      else if (production) this.log('WARNING: LOCAL_VIEWER is set but NODE_ENV=production: IGNORED. Anonymous sockets stay anonymous.');
      else this.log('WARNING: LOCAL_VIEWER is set but SUPABASE_JWT_SECRET/SUPABASE_URL is too: IGNORED. Anonymous sockets stay anonymous.');
    }
    if (!this.verifyKey && !this.jwks) {
      this.log('SUPABASE_JWT_SECRET and SUPABASE_URL unset: every token is refused (only LOCAL_VIEWER sockets can connect)');
    } else if (!this.jwks) {
      this.log('SUPABASE_URL unset: only HS256 tokens are verified (asymmetric ES256/RS256 tokens are refused)');
    }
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
      this.timers.push(setInterval(() => void this.recheckPlans(), this.deps.recheckMs ?? RECHECK_MS));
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

  /** Re-reads every subscriber's plan; a lapsed subscription gets `{t:'plan', plan:'none'}` and a 4402 close. */
  async recheckPlans(): Promise<void> {
    await Promise.all(
      [...this.socks].map(async (s) => {
        if (!s.ready || !s.userId || s.admin) return;
        let plan: Plan;
        try {
          plan = await this.deps.planFor(s.userId);
        } catch (err) {
          this.log(`plan recheck failed for ${s.userId}: ${errMsg(err)}`);
          return; // keep the socket; the next recheck decides
        }
        if (plan !== 'pro') this.refuse(s);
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
    s.userId = userId;
    s.ready = false;
    s.admin = (userId !== null && this.deps.adminIds.has(userId)) || (userId === null && this.localViewer);
    if (s.admin) {
      // Admins (and the dev-only local viewer) need no subscription; 'pro' tells the dashboard to show the full view.
      s.plan = 'pro';
    } else {
      if (!userId) return this.refuse(s);
      try {
        s.plan = await this.deps.planFor(userId);
      } catch (err) {
        this.log(`planFor ${userId} failed: ${errMsg(err)}`);
        return s.ws.close(CLOSE_PLAN_LOOKUP_FAILED, 'plan lookup failed');
      }
      if (s.plan !== 'pro') return this.refuse(s);
    }
    this.send(s, { t: 'plan', plan: 'pro' });
    await this.sendSnapshot(s);
  }

  /**
   * The token's user id, or null. HS256 tokens are checked with SUPABASE_JWT_SECRET; ES256/RS256
   * tokens (Supabase's asymmetric signing keys) with the project JWKS.
   */
  private async verify(token: string): Promise<string | null> {
    try {
      const { alg } = decodeProtectedHeader(token);
      let payload;
      if (alg === 'HS256' && this.verifyKey) {
        ({ payload } = await jwtVerify(token, this.verifyKey, { algorithms: ['HS256'] }));
      } else if (alg && ASYMMETRIC.includes(alg) && this.jwks) {
        ({ payload } = await jwtVerify(token, this.jwks, { algorithms: ASYMMETRIC }));
      } else {
        return null;
      }
      return typeof payload.sub === 'string' && payload.sub ? payload.sub : null;
    } catch (err) {
      // Expired and forged tokens are routine; a JWKS fetch failure is worth knowing about.
      const code = (err as { code?: string })?.code;
      if (code === 'ERR_JWKS_TIMEOUT' || code === 'ERR_JOSE_GENERIC') this.log(`token verification failed: ${errMsg(err)}`);
      return null;
    }
  }

  /** No active subscription: say so, then close with 4402. The socket never goes live. */
  private refuse(s: Sock): void {
    s.ready = false;
    this.send(s, { t: 'plan', plan: 'none' });
    s.ws.close(CLOSE_SUBSCRIPTION_REQUIRED, 'subscription required');
  }

  private async sendSnapshot(s: Sock): Promise<void> {
    try {
      // The last 25 per market, so a busy 5m market never crowds 15m results out; newest first.
      const perKind = await Promise.all((['5m', '15m'] as const).map((kind) =>
        this.deps.recentResults({ limit: RESULTS_PER_MARKET, publicOnly: !s.admin, kind })));
      const seen = new Set<string>();
      const results = perKind.flat()
        .filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)))
        .sort((a, b) => b.publishedSec - a.publishedSec);
      // In-memory state is read after the only await, and the socket goes live in the same
      // synchronous step, so no live message can fall between the snapshot and going live.
      const st = this.deps.snapshotState();
      const calls = st.calls.filter((c) => s.admin || c.public);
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
        // Admins get the read as published; Pro gets proScan (no sub-B grade letter or win chance).
        this.broadcast(msg, (s) => s.admin);
        return this.broadcast(proScan(msg), (s) => !s.admin && this.deps.publicMode && s.plan === 'pro');
      case 'callout': {
        const info = { publishedSec: msg.call.publishedSec, public: msg.public };
        this.calls.set(msg.call.id, info);
        this.prune();
        this.broadcast(msg, (s) => s.admin || (info.public && s.plan === 'pro'));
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

  private send(s: Sock, msg: OutMessage): void {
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

