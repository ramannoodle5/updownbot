import { csvStream } from '../../../../lib/csv';
import { getDb } from '../../../../lib/db/client';
import { listPublicCalls } from '../../../../lib/queries/public';
import { parseResultsQuery } from '../../../../lib/resultsQuery';

/**
 * Every public call matching the filters, streamed as CSV (no cap). `now` is fixed for the whole
 * download, so the visible set cannot shift between pages.
 */
export async function GET(request: Request): Promise<Response> {
  const db = getDb();
  if (!db) return new Response('database not configured', { status: 503 });
  const { filters } = parseResultsQuery(new URL(request.url).searchParams);
  const now = new Date();
  const stream = csvStream(async (page, pageSize) => (await listPublicCalls(db, filters, { page, pageSize }, now)).rows);
  const stamp = now.toISOString().slice(0, 10);
  return new Response(stream, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="dexup-results-${stamp}.csv"`,
      'cache-control': 'public, max-age=60',
    },
  });
}
