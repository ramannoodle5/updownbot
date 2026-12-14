import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { type FrameResult, ReconnectingSocket } from '../src/feeds/socket.ts';

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('ReconnectingSocket (local ws server)', () => {
  let wss: WebSocketServer;
  let url: string;
  let conns: { ws: WebSocket; received: string[] }[];
  let sock: ReconnectingSocket | null;
  const logs: string[] = [];
  const hooks = { log: (m: string) => logs.push(m), onBadFrame: () => {}, onHandlerError: () => {} };

  beforeEach(async () => {
    wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await once(wss, 'listening');
    url = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`;
    conns = [];
    logs.length = 0;
    sock = null;
    wss.on('connection', (ws) => {
      const c = { ws, received: [] as string[] };
      conns.push(c);
      ws.on('message', (d) => c.received.push(d.toString()));
    });
  });

  afterEach(async () => {
    sock?.stop();
    for (const c of wss.clients) c.terminate();
    await new Promise((r) => wss.close(r));
  });

  it('resubscribes on every reconnect', async () => {
    sock = new ReconnectingSocket(
      { name: 't', url, subscribe: [{ op: 'sub', ch: 'trades' }], onMessage: () => 'data' },
      hooks,
      { backoffMinMs: 20 },
    );
    sock.start();
    await until(() => conns.length === 1 && conns[0]!.received.length === 1);
    conns[0]!.ws.close();
    await until(() => conns.length === 2 && conns[1]!.received.length === 1);
    expect(conns.map((c) => c.received)).toEqual([['{"op":"sub","ch":"trades"}'], ['{"op":"sub","ch":"trades"}']]);
  });

  it('tears down an idle socket even while control frames (heartbeats) keep arriving', async () => {
    wss.on('connection', (ws) => {
      const t = setInterval(() => ws.send('{"channel":"heartbeats"}'), 20);
      ws.on('close', () => clearInterval(t));
    });
    const onMessage = (): FrameResult => 'control';
    sock = new ReconnectingSocket({ name: 't', url, onMessage }, hooks, { idleMs: 150, backoffMinMs: 20 });
    sock.start();
    await until(() => conns.length >= 2);
    expect(logs.some((l) => l.includes('no data for 150 ms'))).toBe(true);
  });

  it('data frames keep the socket open', async () => {
    wss.on('connection', (ws) => {
      const t = setInterval(() => ws.send('{"trade":1}'), 20);
      ws.on('close', () => clearInterval(t));
    });
    sock = new ReconnectingSocket({ name: 't', url, onMessage: () => 'data' }, hooks, { idleMs: 150, backoffMinMs: 20 });
    sock.start();
    await new Promise((r) => setTimeout(r, 400));
    expect(conns).toHaveLength(1);
  });

  it("reconnects when the handler says the venue rejected the session", async () => {
    wss.on('connection', (ws) => ws.send('{"type":"error","message":"bad subscribe"}'));
    const onMessage = (m: unknown): FrameResult => ((m as { type?: string }).type === 'error' ? 'reconnect' : 'data');
    sock = new ReconnectingSocket({ name: 't', url, onMessage }, hooks, { backoffMinMs: 20 });
    sock.start();
    await until(() => conns.length >= 2);
  });
});
