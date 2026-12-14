import type { PublicCall } from './queries/public';

const COLUMNS: [string, (c: PublicCall) => string | number | null][] = [
  ['id', (c) => c.id],
  ['published_at', (c) => c.publishedAt.toISOString()],
  ['market', (c) => c.kind],
  ['direction', (c) => c.direction],
  ['grade', (c) => c.grade],
  ['win_chance', (c) => c.p],
  ['worth_it_up_to', (c) => c.maxPrice],
  ['ask_at_publish', (c) => c.askAtPublish],
  ['entry_fill', (c) => c.entryFill],
  ['outcome', (c) => c.outcome],
  ['pnl_usd', (c) => c.pnlUsd],
  ['model_version', (c) => c.modelVersion],
  ['slug', (c) => c.slug],
];

function cell(v: string | number | null): string {
  if (v === null) return '';
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** RFC 4180 CSV of public calls (CRLF line endings, trailing newline). */
export function callsToCsv(calls: PublicCall[]): string {
  const lines = [COLUMNS.map(([h]) => h).join(',')];
  for (const c of calls) lines.push(COLUMNS.map(([, f]) => cell(f(c))).join(','));
  return lines.join('\r\n') + '\r\n';
}
