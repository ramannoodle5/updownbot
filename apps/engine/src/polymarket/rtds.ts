import { z } from 'zod';
import type { FrameResult } from '../feeds/socket.ts';

/**
 * Chainlink's 60 s BTC/USD TWAP, the "price to beat" of the Up/Down markets.
 *
 * Status on 2026-12-14 (docs.polymarket.com + live probe): RTDS (`wss://ws-live-data.polymarket.com`)
 * no longer serves price topics. Subscribing to `crypto_prices_twap_sixty` returns
 * `{"statusCode":400,"body":{"message":"Price topics moved to PolyBolt ..."}}`. The replacement,
 * PolyBolt `wss://ws-live-v2.polymarket.com/ws` channel `price.crypto.twap` with
 * `{"symbol":"btcusd","window_seconds":60,"provider":"chainlink"}`, requires CLOB API credentials
 * plus a Chainlink Data Streams key in an `{"op":"auth"}` frame (unauthenticated subscribes get
 * `{"op":"error","code":"auth_required"}`). We have neither, so there is no transport: `start()`
 * logs why and `available` stays false, and the runner uses `twap60` from exchange bars ("est.").
 *
 * `ingest()` already parses PolyBolt TWAP frames (snapshot `payload.data[]` and live updates;
 * `full_accuracy_value` preferred over the float `value`, timestamps in ms), so adding the
 * authenticated socket later only has to feed frames in.
 */
export const POLYBOLT_URL = 'wss://ws-live-v2.polymarket.com/ws';
export const TWAP_SUBSCRIPTION = {
  channel: 'price.crypto.twap',
  filter: { symbol: 'btcusd', window_seconds: 60, provider: 'chainlink' },
} as const;

const KEEP_SEC = 2 * 60 * 60;
const NEAREST_SEC = 2;
const AVAILABLE_MS = 30_000;

const decimal = z.union([z.number(), z.string().trim().min(1).transform(Number)]).pipe(z.number().positive());
const Point = z.object({
  timestamp: z.number().int().positive(),
  value: decimal.optional(),
  full_accuracy_value: decimal.optional(),
});
const TwapFrame = z.object({
  channel: z.literal('price.crypto.twap'),
  payload: z.union([
    z.object({ symbol: z.string(), window_seconds: z.number().optional(), data: z.array(Point) }),
    Point.extend({ symbol: z.string(), window_seconds: z.number().optional() }),
  ]),
});

export interface ChainlinkTwapOptions {
  now?: () => number;
  log?: (msg: string) => void;
}

export class ChainlinkTwap {
  private readonly values = new Map<number, number>();
  private readonly now: () => number;
  private readonly log: (msg: string) => void;
  private lastMsgAt = -Infinity;
  private maxTs = -Infinity;

  constructor(opts: ChainlinkTwapOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((m) => console.log(`[chainlink] ${m}`));
  }

  /** True when a TWAP value arrived in the last 30 s. */
  get available(): boolean {
    return this.now() - this.lastMsgAt <= AVAILABLE_MS;
  }

  start(): void {
    this.log(
      'TWAP unavailable: RTDS price topics moved to PolyBolt, which needs CLOB API credentials and a Chainlink key; ' +
        'the runner uses the exchange twap60 (est.)',
    );
  }

  stop(): void {}

  /** The TWAP at exactly `tsSec`, else the nearest sample within ±2 s, else null. */
  valueAt(tsSec: number): number | null {
    const exact = this.values.get(tsSec);
    if (exact !== undefined) return exact;
    for (let d = 1; d <= NEAREST_SEC; d++) {
      const v = this.values.get(tsSec - d) ?? this.values.get(tsSec + d);
      if (v !== undefined) return v;
    }
    return null;
  }

  /** Parses one PolyBolt frame. Never throws: bad frames return 'bad', other channels/acks 'control'. */
  ingest(msg: unknown): FrameResult {
    const f = TwapFrame.safeParse(msg);
    if (!f.success) {
      const channel = (msg as { channel?: unknown; op?: unknown } | null)?.channel;
      const isOther = msg !== null && typeof msg === 'object' && (channel !== 'price.crypto.twap' || 'op' in msg);
      return isOther ? 'control' : 'bad';
    }
    const p = f.data.payload;
    if (p.symbol !== 'btcusd' || (p.window_seconds !== undefined && p.window_seconds !== 60)) return 'control';
    const points = 'data' in p ? p.data : [p];
    let stored = 0;
    for (const pt of points) {
      const v = pt.full_accuracy_value ?? pt.value;
      if (v === undefined || !Number.isFinite(v)) continue;
      this.store(Math.floor(pt.timestamp / 1000), v);
      stored++;
    }
    if (stored === 0 && points.length > 0) return 'bad';
    this.lastMsgAt = this.now();
    return 'data';
  }

  private store(tsSec: number, value: number): void {
    this.values.set(tsSec, value);
    if (tsSec > this.maxTs) this.maxTs = tsSec;
    const cutoff = this.maxTs - KEEP_SEC;
    for (const ts of this.values.keys()) if (ts < cutoff) this.values.delete(ts);
  }
}
