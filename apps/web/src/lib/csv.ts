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

const HEADER = COLUMNS.map(([h]) => h).join(',') + '\r\n';
const line = (c: PublicCall) => COLUMNS.map(([, f]) => cell(f(c))).join(',') + '\r\n';

/** RFC 4180 CSV of public calls (CRLF line endings, trailing newline). */
export function callsToCsv(calls: PublicCall[]): string {
  return HEADER + calls.map(line).join('');
}

/** Streams every row: pages of `batch` are fetched until a short page. No cap, no truncation. */
export function csvStream(fetchPage: (page: number, size: number) => Promise<PublicCall[]>, batch = 1000): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let page = 0;
  let done = false;
  return new ReadableStream({
    async pull(ctrl) {
      if (page === 0) {
        page = 1;
        ctrl.enqueue(enc.encode(HEADER));
        return;
      }
      if (done) return ctrl.close();
      const rows = await fetchPage(page, batch);
      page += 1;
      if (rows.length < batch) done = true;
      if (rows.length) ctrl.enqueue(enc.encode(rows.map(line).join('')));
      if (done) ctrl.close();
    },
  });
}
