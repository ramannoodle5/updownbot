import { eventPrices, type EventPrices } from './gamma.ts';

/** How often one window's price to beat is asked for while Polymarket has not published it. */
export const STRIKE_RETRY_MS = 5_000;
/** Windows that started longer ago than this are not looked up (nothing on screen needs them). */
export const STRIKE_MAX_AGE_SEC = 20 * 60;
const KEEP = 64;

export interface OfficialStrikeDeps {
  prices?: (slug: string) => Promise<EventPrices>;
  nowMs?: () => number;
}

/**
 * Polymarket's official price to beat by window start (Chainlink's 60 s TWAP at that moment, as
 * shown in each Up/Down event's `eventMetadata`). It appears about 45 s after the window opens.
 * `valueAt(start)` answers from the cache and, while it has no value, asks Gamma in the background
 * at most every STRIKE_RETRY_MS. 5m and 15m windows that open together share the value (it is the
 * same Chainlink TWAP), so the lookup always uses the 5m event, which exists for every start.
 * Same shape as ChainlinkTwap.valueAt, so the runner treats both alike.
 */
export class OfficialStrikes {
  private readonly values = new Map<number, number>();
  private readonly lastTry = new Map<number, number>();
  private readonly inFlight = new Set<number>();
  private readonly prices: (slug: string) => Promise<EventPrices>;
  private readonly nowMs: () => number;

  constructor(deps: OfficialStrikeDeps = {}) {
    this.prices = deps.prices ?? ((slug) => eventPrices(slug, { log: () => {} }));
    this.nowMs = deps.nowMs ?? Date.now;
  }

  valueAt(startSec: number): number | null {
    const hit = this.values.get(startSec);
    if (hit !== undefined) return hit;
    this.maybeFetch(startSec);
    return null;
  }

  /** Resolves once in-flight lookups settle (tests). */
  async settle(): Promise<void> {
    while (this.inFlight.size) await new Promise((r) => setTimeout(r, 0));
  }

  private maybeFetch(startSec: number): void {
    const now = this.nowMs();
    const age = now / 1000 - startSec;
    if (age < 0 || age > STRIKE_MAX_AGE_SEC || this.inFlight.has(startSec)) return;
    const last = this.lastTry.get(startSec);
    if (last !== undefined && now - last < STRIKE_RETRY_MS) return;
    this.lastTry.set(startSec, now);
    this.inFlight.add(startSec);
    this.prices(`btc-updown-5m-${startSec}`)
      .then((p) => {
        if (p.priceToBeat !== null) this.store(startSec, p.priceToBeat);
      })
      .catch(() => {})
      .finally(() => this.inFlight.delete(startSec));
  }

  private store(startSec: number, value: number): void {
    this.values.set(startSec, value);
    this.lastTry.delete(startSec);
    for (const m of [this.values, this.lastTry]) {
      while (m.size > KEEP) m.delete(m.keys().next().value!);
    }
  }
}
