/**
 * Exchange-time clock for the live engine. Bars are keyed by exchange trade time, so seconds must
 * be closed by exchange time, not the local wall clock (a PC 1.6 s ahead closed every second before
 * its trades arrived, and they were all dropped as late).
 *
 * offset = receive time (local) − trade time (exchange), which includes network latency. Each local
 * second keeps its minimum delta (the least-delayed trade); the offset is the median of those
 * minima over the last `windowSec` seconds, which is robust to slow trades and to one bad venue.
 */
export class ExchangeClock {
  private readonly windowSec: number;
  private readonly graceMs: number;
  /** local second → minimum (recv − ts) seen in it */
  private readonly minBySec = new Map<number, number>();

  constructor(opts: { windowSec?: number; graceMs?: number } = {}) {
    this.windowSec = opts.windowSec ?? 30;
    this.graceMs = opts.graceMs ?? 750;
  }

  observe(recvMs: number, tsMs: number): void {
    const sec = Math.floor(recvMs / 1000);
    const d = recvMs - tsMs;
    const cur = this.minBySec.get(sec);
    if (cur === undefined || d < cur) this.minBySec.set(sec, d);
  }

  /** Current offset estimate (ms, local − exchange incl. latency); 0 before any trade. */
  offsetMs(nowMs: number): number {
    const from = Math.floor(nowMs / 1000) - this.windowSec;
    const v: number[] = [];
    for (const [s, d] of this.minBySec) {
      if (s < from) this.minBySec.delete(s);
      else v.push(d);
    }
    if (!v.length) return 0;
    v.sort((a, b) => a - b);
    const m = v.length >> 1;
    return v.length % 2 ? v[m]! : Math.round((v[m - 1]! + v[m]!) / 2);
  }

  /** Exchange time now (ms): local time corrected by the offset. */
  exchangeMs(nowMs: number): number {
    return nowMs - this.offsetMs(nowMs);
  }

  /**
   * Every second < the returned one is closable: its trades (exchange time) should all have arrived,
   * i.e. corrected time ≥ (S+1)·1000 + graceMs.
   */
  closableSec(nowMs: number): number {
    return Math.floor((this.exchangeMs(nowMs) - this.graceMs) / 1000);
  }
}
