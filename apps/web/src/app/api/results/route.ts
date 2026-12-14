import { getDb } from '../../../lib/db/client';
import { listPublicCalls, publicStatRows } from '../../../lib/queries/public';
import { parseResultsQuery, RESULTS_PAGE_SIZE } from '../../../lib/resultsQuery';
import { summarize } from '../../../lib/stats';

const PAGE_SIZE = RESULTS_PAGE_SIZE;

/** Public track record as JSON. Only settled public calls whose window has ended; never scalp data or votes. */
export async function GET(request: Request): Promise<Response> {
  const db = getDb();
  if (!db) return Response.json({ error: 'database not configured' }, { status: 503 });
  const { filters, page } = parseResultsQuery(new URL(request.url).searchParams);
  const now = new Date();
  const [list, statRows] = await Promise.all([
    listPublicCalls(db, filters, { page, pageSize: PAGE_SIZE }, now),
    publicStatRows(db, now),
  ]);
  return Response.json(
    { summary: summarize(statRows, now), page, pageSize: PAGE_SIZE, total: list.total, rows: list.rows },
    { headers: { 'cache-control': 'public, max-age=30, s-maxage=60' } },
  );
}
