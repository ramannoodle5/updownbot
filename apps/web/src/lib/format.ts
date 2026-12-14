/** Display helpers shared by pages, the CSV export and share cards. All output is plain text. */

/** Price in cents: 0.55 → "55¢". */
export function cents(price: number | null | undefined): string {
  if (price === null || price === undefined || !Number.isFinite(price)) return '—';
  return `${Math.round(price * 100)}¢`;
}

/** Probability → "72%". */
export function pct(p: number | null | undefined, digits = 0): string {
  if (p === null || p === undefined || !Number.isFinite(p)) return '—';
  return `${(p * 100).toFixed(digits)}%`;
}

/** Signed dollars: 82 → "+$82.00", -100 → "−$100.00". */
export function usd(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const sign = v > 0 ? '+' : v < 0 ? '−' : '';
  return `${sign}$${Math.abs(v).toFixed(2)}`;
}

/** Signed percent already in percent units: 12.3 → "+12.3%". */
export function signedPct(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const sign = v > 0 ? '+' : v < 0 ? '−' : '';
  return `${sign}${Math.abs(v).toFixed(1)}%`;
}

/** UTC timestamp "2027-01-15 14:05 UTC" (stable for screenshots and records). */
export function utc(d: Date | string | number): string {
  const iso = new Date(d).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

export function marketLabel(kind: string): string {
  return kind === '15m' ? 'BTC 15m' : 'BTC 5m';
}

export function polymarketUrl(slug: string): string {
  return `https://polymarket.com/event/${encodeURIComponent(slug)}`;
}
