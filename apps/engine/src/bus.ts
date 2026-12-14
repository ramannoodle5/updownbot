import { EventEmitter } from 'node:events';
import type { Bar, Direction, Grade, MarketKind, MarketWindow, PublishedCall } from '@dexup/core';

/**
 * Live messages for the website (the gateway relays them). `scan` deliberately carries no
 * probability or edge: only the indicator tally and the grade.
 */
export type LiveMessage =
  | { t: 'bar'; kind: '1s'; bar: Bar }
  | { t: 'window'; window: MarketWindow; priceToBeat: number | null; priceToBeatEst: boolean }
  | { t: 'scan'; kind: MarketKind; agree: number; total: number; direction: Direction; grade: Grade }
  | { t: 'callout'; call: PublishedCall }
  | { t: 'event'; callId: string; type: 'WARNING' | 'LOCK_IN'; value: number }
  | { t: 'result'; callId: string; outcome: 'WIN' | 'LOSS' | 'VOID' }
  | { t: 'health'; healthy: boolean };

export interface BusEvents {
  message: [LiveMessage];
}

/** In-process fan-out of live messages. A throwing listener is logged, never propagated. */
export class Bus extends EventEmitter<BusEvents> {
  listenerErrors = 0;

  constructor(private readonly log: (msg: string) => void = (m) => console.error(`[bus] ${m}`)) {
    super();
  }

  publish(msg: LiveMessage): void {
    try {
      this.emit('message', msg);
    } catch (err) {
      this.listenerErrors++;
      this.log(`listener error on ${msg.t}: ${(err as Error)?.message ?? String(err)}`);
    }
  }
}
