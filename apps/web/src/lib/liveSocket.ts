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
/** How long the anonymous fallback lasts before the token is tried again. */
export const FALLBACK_MS = 5 * 60_000;
/** The gateway closes a socket that has not authenticated within 5 s; never wait longer than this for a token. */
export const TOKEN_TIMEOUT_MS = 3000;

/** The token, or null if `getToken` fails or takes longer than `ms`. */
function tokenWithin(getToken: () => Promise<string | null>, ms: number): Promise<string | null> {
  return new Promise((done) => {
    const timer = setTimeout(() => done(null), ms);
    getToken().then(
      (t) => { clearTimeout(timer); done(t); },
      () => { clearTimeout(timer); done(null); },
    );
  });
}

export interface LiveConnectionOpts {
  url: string;
  getToken(): Promise<string | null>;
  onMessage(msg: ServerMessage): void;
  onStatus(status: LiveStatus): void;
  /** true: the token was refused repeatedly and the tab fell back to the free feed; false: it recovered. */
  onAuthFallback?(on: boolean): void;
}

/** Browser WebSocket to the gateway: auth on open, backoff reconnects, a silence watchdog. */
export class LiveConnection {
  private ws: WebSocket | null = null;
  private attempt = 0;
  private authFailures = 0;
  /** Anonymous (free feed) until this time after repeated token refusals. */
  private anonymousUntil = 0;
  private fellBack = false;
  /** The current socket sent a non-null token. */
  private sentToken = false;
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
    this.sentToken = false;
    this.lastMsgAt = Date.now();
    ws.onopen = () => {
      void (async () => {
        const anonymous = Date.now() < this.anonymousUntil;
        const token = anonymous ? null : await tokenWithin(() => this.o.getToken(), TOKEN_TIMEOUT_MS);
        if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
        ws.send(JSON.stringify({ op: 'auth', token }));
        this.sentToken = token !== null;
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
        if (this.sentToken) {
          this.authFailures = 0;
          if (this.fellBack) {
            this.fellBack = false;
            this.o.onAuthFallback?.(false);
          }
        }
        this.o.onStatus('live');
      }
      this.o.onMessage(msg);
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      // Only a refused token counts (not a timeout before auth, nor a null token).
      if (ev.code === CLOSE_AUTH && this.sentToken && ++this.authFailures >= AUTH_FAILURES_BEFORE_FALLBACK) {
        this.authFailures = 0;
        this.anonymousUntil = Date.now() + FALLBACK_MS;
        this.fellBack = true;
        this.o.onAuthFallback?.(true);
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
