// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveConnection, TOKEN_TIMEOUT_MS } from '../src/lib/liveSocket';

class FakeWS {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static all: FakeWS[] = [];
  readyState = FakeWS.CONNECTING;
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    FakeWS.all.push(this);
  }
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  close() {
    this.readyState = FakeWS.CLOSED;
  }
  open() {
    this.readyState = FakeWS.OPEN;
    this.onopen?.();
  }
  serverClose(code: number) {
    this.readyState = FakeWS.CLOSED;
    this.onclose?.({ code });
  }
  snapshot() {
    this.onmessage?.({ data: JSON.stringify({ t: 'snapshot', windows: [], calls: [], bars1s: [], bars1m: [], results: [], healthy: true }) });
  }
}

const last = () => FakeWS.all.at(-1)!;
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

let conn: LiveConnection | null = null;
beforeEach(() => {
  vi.useFakeTimers();
  FakeWS.all = [];
  vi.stubGlobal('WebSocket', FakeWS);
});
afterEach(() => {
  conn?.stop();
  conn = null;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function start(getToken: () => Promise<string | null>) {
  const events: string[] = [];
  conn = new LiveConnection({
    url: 'ws://x/live',
    getToken,
    onMessage: () => {},
    onStatus: (s) => events.push(s),
    onAuthFallback: (on) => events.push(on ? 'fallback' : 'recovered'),
  });
  conn.start();
  return events;
}

/** Runs one connection: open, the auth message, then the server's answer. */
async function cycle(answer: 'snapshot' | number) {
  const ws = last();
  ws.open();
  await flush();
  if (answer === 'snapshot') ws.snapshot();
  else ws.serverClose(answer);
  return ws;
}

describe('LiveConnection auth', () => {
  it('a slow getToken times out after 3 s and a null token is sent', async () => {
    expect(TOKEN_TIMEOUT_MS).toBe(3000);
    start(() => new Promise(() => {})); // never resolves
    last().open();
    await flush();
    expect(last().sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(TOKEN_TIMEOUT_MS);
    expect(last().sent).toEqual([{ op: 'auth', token: null }]);
  });

  it('a 4401 after a null token (or before auth was sent) is not counted as a refused token', async () => {
    const events = start(async () => 'tok');
    for (let i = 0; i < 4; i++) {
      last().open(); // closed before the auth frame went out
      last().serverClose(4401);
      await vi.advanceTimersByTimeAsync(60_000);
    }
    expect(events).not.toContain('fallback');
  });

  it('after 3 refused tokens it reports the failure but never goes anonymous (there is no free feed)', async () => {
    let token: string | null = 'bad';
    const events = start(async () => token);
    for (let i = 0; i < 3; i++) {
      const ws = await cycle(4401);
      expect(ws.sent).toEqual([{ op: 'auth', token: 'bad' }]);
      await vi.advanceTimersByTimeAsync(60_000);
    }
    expect(events).toContain('fallback');
    // Still the token, not null.
    let ws = await cycle(4401);
    expect(ws.sent).toEqual([{ op: 'auth', token: 'bad' }]);
    await vi.advanceTimersByTimeAsync(60_000);
    token = 'good';
    ws = await cycle('snapshot');
    expect(ws.sent).toEqual([{ op: 'auth', token: 'good' }]);
    expect(events.at(-2)).toBe('recovered');
  });

  it('4402 (subscription required) stops reconnecting and reports "refused"', async () => {
    const events = start(async () => 'tok');
    await cycle(4402);
    const sockets = FakeWS.all.length;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeWS.all.length).toBe(sockets);
    expect(events.at(-1)).toBe('refused');
    expect(events).not.toContain('fallback');
  });
});
