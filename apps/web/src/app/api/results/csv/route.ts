import { callsToCsv } from '../../../../lib/csv';
import { getDb } from '../../../../lib/db/client';
import { listPublicCalls } from '../../../../lib/queries/public';
import { parseResultsQuery } from '../../../../lib/resultsQuery';

const MAX_ROWS = 100_000;

/** Every public call matching the filters, as CSV. */
export async function GET(request: Request): Promise<Response> {
  const db = getDb();
  if (!db) return new Response('database not configured', { status: 503 });
  const { filters } = parseResultsQuery(new URL(request.url).searchParams);
  const now = new Date();
  const { rows } = await listPublicCalls(db, filters, { page: 1, pageSize: MAX_ROWS }, now);
  const stamp = now.toISOString().slice(0, 10);
  return new Response(callsToCsv(rows), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="dexup-results-${stamp}.csv"`,
      'cache-control': 'public, max-age=60',
    },
  });
}
