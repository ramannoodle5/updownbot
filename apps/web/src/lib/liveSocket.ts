import type { ServerMessage } from '../../../engine/src/bus.ts';

export type LiveStatus = 'connecting' | 'live' | 'reconnecting';

/** Reconnect delay: 1 s doubling to 30 s, plus up to 30% jitter (`jitter` in [0, 1]). */
export function backoffMs(attempt: number, jitter = Math.random()): number {
  const base = Math.min(30_000, 1000 * 2 ** Math.min(attempt, 15));
  return Math.round(base * (1 + 0.3 * jitter));
}

/** Bars arrive every second; this long without any message means the socket is dead (e.g. after sleep). */
export const SILENCE_MS = 15_000;
/** The gateway closes with this code on a bad or expired token. */
const CLOSE_AUTH = 4401;
/** After this many token refusals in a row, connect anonymously (free feed) instead of looping. */
const AUTH_FAILURES_BEFORE_FALLBACK = 3;

export interface LiveConnectionOpts {
  url: string;
  getToken(): Promise<string | null>;
  onMessage(msg: ServerMessage): void;
  onStatus(status: LiveStatus): void;
  onAuthFallback?(): void;
}

/** Browser WebSocket to the gateway: auth on open, backoff reconnects, a silence watchdog. */
export class LiveConnection {
  private ws: WebSocket | null = null;
  private attempt = 0;
  private authFailures = 0;
  private anonymous = false;
  private stopped = false;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private lastMsgAt = 0;

  constructor(private readonly o: LiveConnectionOpts) {}

  start(): void {
    this.stopped = false;
    this.connect();
    this.watchdog = setInterval(() => this.checkSilence(), 5_000);
    document.addEventListener('visibilitychange', this.onWake);
    window.addEventListener('online', this.onWake);
  }

  stop(): void {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    if (this.watchdog) clearInterval(this.watchdog);
    document.removeEventListener('visibilitychange', this.onWake);
    window.removeEventListener('online', this.onWake);
    this.detach()?.close();
  }

  /** Back from a hidden tab or offline: reconnect now rather than waiting out the backoff. */
  private readonly onWake = (): void => {
    if (this.stopped || document.visibilityState !== 'visible') return;
    const open = this.ws && this.ws.readyState <= WebSocket.OPEN;
    if (open && Date.now() - this.lastMsgAt < SILENCE_MS) return;
    this.attempt = 0;
    this.drop();
  };

  private connect(): void {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.o.url);
    } catch {
      return this.schedule();
    }
    this.ws = ws;
    this.lastMsgAt = Date.now();
    ws.onopen = () => {
      void (async () => {
        let token: string | null = null;
        if (!this.anonymous) {
          try {
            token = await this.o.getToken();
          } catch {
            token = null;
          }
        }
        if (this.ws === ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op: 'auth', token }));
      })();
    };
    ws.onmessage = (ev) => {
      this.lastMsgAt = Date.now();
      let msg: ServerMessage;
      try {
        msg = JSON.parse(String(ev.data)) as ServerMessage;
      } catch {
        return;
      }
      if (msg.t === 'snapshot') {
        this.attempt = 0;
        this.authFailures = 0;
        this.o.onStatus('live');
      }
      this.o.onMessage(msg);
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (ev.code === CLOSE_AUTH && !this.anonymous && ++this.authFailures >= AUTH_FAILURES_BEFORE_FALLBACK) {
        this.anonymous = true;
        this.o.onAuthFallback?.();
      }
      this.schedule();
    };
  }

  private checkSilence(): void {
    if (this.ws?.readyState === WebSocket.OPEN && Date.now() - this.lastMsgAt > SILENCE_MS) this.drop();
  }

  /** Abandons the current socket (it may never report close after a sleep) and reconnects. */
  private drop(): void {
    this.detach()?.close();
    this.schedule(0);
  }

  private detach(): WebSocket | null {
    const ws = this.ws;
    this.ws = null;
    if (ws) ws.onopen = ws.onmessage = ws.onclose = null;
    return ws;
  }

  private schedule(delay = backoffMs(this.attempt++)): void {
    if (this.stopped) return;
    this.o.onStatus('reconnecting');
    if (this.retry) clearTimeout(this.retry);
    this.retry = setTimeout(() => this.connect(), delay);
  }
}
