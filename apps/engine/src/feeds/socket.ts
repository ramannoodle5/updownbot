import WebSocket from 'ws';

const frame = (msg: object | string): string => (typeof msg === 'string' ? msg : JSON.stringify(msg));

/**
 * What a handler made of one frame:
 * - `data`: live market data. Only this re-arms the idle timer and counts toward a stable connection.
 * - `control`: acks, pongs, heartbeats. Ignored, so they cannot keep a dead data channel "alive".
 * - `bad`: shape mismatch, counted by `onBadFrame`.
 * - `reconnect`: the venue rejected us (e.g. a subscribe error); tear down and reconnect.
 */
export type FrameResult = 'data' | 'control' | 'bad' | 'reconnect';

export interface SocketSpec {
  name: string;
  url: string;
  /** Sent on every open, so a reconnect resubscribes. A function is re-evaluated on each open. */
  subscribe?: object[] | (() => object[]);
  /** An object is sent as JSON; a string is sent as a raw text frame (e.g. Polymarket's `PING`). */
  ping?: { everyMs: number; msg: object | string };
  /** Non-JSON text frames that are heartbeat replies (e.g. `PONG`): counted as control, not bad. */
  controlText?: string[];
  onMessage(msg: unknown): FrameResult;
}

export interface SocketHooks {
  log(msg: string): void;
  onBadFrame(): void;
  onHandlerError(err: unknown): void;
}

export interface SocketTiming {
  backoffMinMs: number;
  backoffMaxMs: number;
  /** An open socket with no `data` frame for this long is torn down and reconnected. */
  idleMs: number;
  /** The backoff resets only if the connection stayed open this long and delivered data. */
  stableMs: number;
  handshakeTimeoutMs: number;
}

export const DEFAULT_TIMING: SocketTiming = {
  backoffMinMs: 1_000,
  backoffMaxMs: 30_000,
  idleMs: 15_000,
  stableMs: 10_000,
  handshakeTimeoutMs: 10_000,
};

/** One WebSocket that reconnects with exponential backoff (1 → 30 s) and resubscribes on open. */
export class ReconnectingSocket {
  private ws: WebSocket | null = null;
  private readonly t: SocketTiming;
  private delay: number;
  private stopped = true;
  private retryTimer: NodeJS.Timeout | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly spec: SocketSpec,
    private readonly hooks: SocketHooks,
    timing: Partial<SocketTiming> = {},
  ) {
    this.t = { ...DEFAULT_TIMING, ...timing };
    this.delay = this.t.backoffMinMs;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.ws?.terminate();
    this.ws = null;
  }

  /** Writes to the socket if it is open (objects as JSON, strings raw). Returns false otherwise. */
  send(msg: object | string): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(frame(msg));
    return true;
  }

  private clearTimers(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.idleTimer = this.pingTimer = null;
  }

  private armIdle(ws: WebSocket): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.hooks.log(`${this.spec.name}: no data for ${this.t.idleMs} ms, reconnecting`);
      ws.terminate();
    }, this.t.idleMs);
  }

  private connect(): void {
    const ws = new WebSocket(this.spec.url, { handshakeTimeout: this.t.handshakeTimeoutMs });
    this.ws = ws;
    let openedAt: number | null = null;
    let gotData = false;

    ws.on('open', () => {
      openedAt = Date.now();
      this.hooks.log(`${this.spec.name}: open`);
      const sub = this.spec.subscribe;
      for (const s of (typeof sub === 'function' ? sub() : sub) ?? []) ws.send(frame(s));
      const ping = this.spec.ping;
      if (ping) this.pingTimer = setInterval(() => ws.send(frame(ping.msg)), ping.everyMs);
      this.armIdle(ws);
    });

    ws.on('message', (raw) => {
      const text = raw.toString();
      if (this.spec.controlText?.includes(text)) return;
      let msg: unknown;
      try {
        msg = JSON.parse(text);
      } catch {
        this.hooks.onBadFrame();
        return;
      }
      let r: FrameResult;
      try {
        r = this.spec.onMessage(msg);
      } catch (err) {
        this.hooks.onHandlerError(err);
        return;
      }
      if (r === 'data') {
        gotData = true;
        this.armIdle(ws);
      } else if (r === 'bad') {
        this.hooks.onBadFrame();
      } else if (r === 'reconnect') {
        this.hooks.log(`${this.spec.name}: venue rejected the session, reconnecting`);
        ws.terminate();
      }
    });

    ws.on('error', (err) => this.hooks.log(`${this.spec.name}: error ${err.message}`));

    ws.on('close', (code) => {
      this.clearTimers();
      if (this.stopped || this.ws !== ws) return;
      if (gotData && openedAt !== null && Date.now() - openedAt >= this.t.stableMs) this.delay = this.t.backoffMinMs;
      this.hooks.log(`${this.spec.name}: closed (${code}), retry in ${this.delay} ms`);
      this.retryTimer = setTimeout(() => this.connect(), this.delay);
      this.delay = Math.min(this.delay * 2, this.t.backoffMaxMs);
    });
  }
}
