/** Live 1s bars the smoke test must see (one minute of streaming). */
export const MIN_BARS = 60;

const KINDS = ['5m', '15m'] as const;
type Kind = (typeof KINDS)[number];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const kindOf = (w: unknown): Kind | null => {
  const k = isObj(w) ? w.kind : null;
  return k === '5m' || k === '15m' ? k : null;
};

/**
 * What the deployment smoke test has seen on the gateway so far: a snapshot, ≥ MIN_BARS live
 * bars, a window for each market (from the snapshot or a live `window`), a scan and feeds healthy
 * (the snapshot's `healthy`, a `health` message, or the /healthz probe; `health` is only sent on change).
 */
export class SmokeTally {
  private snapshot = false;
  private bars = 0;
  private readonly windows = new Set<Kind>();
  private scan = false;
  private healthy = false;

  record(msg: unknown): void {
    if (!isObj(msg)) return;
    switch (msg.t) {
      case 'snapshot':
        this.snapshot = true;
        if (Array.isArray(msg.windows)) for (const w of msg.windows) this.addWindow(isObj(w) ? w.window : null);
        if (typeof msg.healthy === 'boolean') this.healthy = msg.healthy;
        break;
      case 'bar':
        this.bars++;
        break;
      case 'window':
        this.addWindow(msg.window);
        break;
      case 'scan':
        this.scan = true;
        break;
      case 'health':
        this.healthy = msg.healthy === true;
        break;
    }
  }

  healthProbe(ok: boolean): void {
    this.healthy = ok;
  }

  missing(): string[] {
    const out: string[] = [];
    if (!this.snapshot) out.push('snapshot');
    if (this.bars < MIN_BARS) out.push(`bar x${MIN_BARS} (${this.bars} so far)`);
    for (const k of KINDS) if (!this.windows.has(k)) out.push(`window ${k}`);
    if (!this.scan) out.push('scan');
    if (!this.healthy) out.push('health:true');
    return out;
  }

  done(): boolean {
    return this.missing().length === 0;
  }

  private addWindow(w: unknown): void {
    const k = kindOf(w);
    if (k) this.windows.add(k);
  }
}
