import { config, type Venue } from '@dexup/core';

export const VENUES: readonly Venue[] = ['binance-fut', 'binance-spot', 'coinbase', 'bybit'];
const DEFAULT_PRIMARIES = 'binance-fut,coinbase';

const isVenue = (s: string): s is Venue => (VENUES as readonly string[]).includes(s);

/** Reads PRIMARY_VENUES (comma list, default `binance-fut,coinbase`). Throws on unknown names. */
export function parsePrimaryVenues(env: Record<string, string | undefined> = process.env): Venue[] {
  const raw = env.PRIMARY_VENUES?.trim() || DEFAULT_PRIMARIES;
  const out: Venue[] = [];
  for (const name of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
    if (!isVenue(name)) throw new Error(`PRIMARY_VENUES: unknown venue "${name}" (valid: ${VENUES.join(', ')})`);
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

/** Feed liveness. Healthy = every primary venue was seen within staleFeedMs. */
export class Health {
  private last = new Map<Venue, number>();

  constructor(
    private readonly primaries: readonly Venue[],
    private readonly staleMs: number = config.staleFeedMs,
  ) {
    if (primaries.length === 0) throw new Error('Health needs at least one primary venue');
  }

  mark(venue: Venue, tsMs: number): void {
    const prev = this.last.get(venue);
    if (prev === undefined || tsMs > prev) this.last.set(venue, tsMs);
  }

  healthy(nowMs: number): boolean {
    return this.primaries.every((v) => {
      const t = this.last.get(v);
      return t !== undefined && nowMs - t <= this.staleMs;
    });
  }

  /** Last message time (epoch ms) of every known venue, primaries and the rest; null if never seen. */
  lastSeen(): Record<Venue, number | null> {
    const out = {} as Record<Venue, number | null>;
    for (const v of VENUES) out[v] = this.last.get(v) ?? null;
    return out;
  }

  /** ms since each venue was last seen; Infinity if never seen. */
  snapshot(nowMs: number): Record<Venue, number> {
    const out = {} as Record<Venue, number>;
    for (const v of VENUES) {
      const t = this.last.get(v);
      out[v] = t === undefined ? Infinity : nowMs - t;
    }
    return out;
  }
}

/** /healthz fails when the last finished tick is older than this (a hung loop, e.g. a stuck DB call). */
export const MAX_TICK_AGE_MS = 5000;

/** /healthz: every primary feed fresh, and the engine loop finished a tick within MAX_TICK_AGE_MS. */
export function engineHealthy(o: { feedsHealthy: boolean; lastTickMs: number | null; nowMs: number }): boolean {
  return o.feedsHealthy && o.lastTickMs !== null && o.nowMs - o.lastTickMs <= MAX_TICK_AGE_MS;
}
