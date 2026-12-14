import type { CallFilters } from './queries/public';
import { isShownGrade } from './stats';

type Params = URLSearchParams | Record<string, string | string[] | undefined>;

function get(p: Params, key: string): string | undefined {
  if (p instanceof URLSearchParams) return p.get(key) ?? undefined;
  const v = p[key];
  return Array.isArray(v) ? v[0] : v;
}

function day(v: string | undefined, endOfDay: boolean): Date | undefined {
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return undefined;
  const d = new Date(`${v}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/** Filters from /results and /api/results query strings (market, grade, model, from, to, page). Junk is ignored. */
export function parseResultsQuery(p: Params): { filters: CallFilters; page: number } {
  const filters: CallFilters = {};
  const market = get(p, 'market');
  if (market === '5m' || market === '15m') filters.kind = market;
  const grade = get(p, 'grade');
  if (grade && isShownGrade(grade)) filters.grade = grade;
  const model = get(p, 'model')?.trim();
  if (model && model.length <= 40) filters.model = model;
  const from = day(get(p, 'from'), false);
  if (from) filters.from = from;
  const to = day(get(p, 'to'), true);
  if (to) filters.to = to;
  const page = Math.floor(Number(get(p, 'page')));
  return { filters, page: Number.isFinite(page) && page >= 1 ? page : 1 };
}

/** The query string for a set of filters (used by pagination and the CSV link). */
export function resultsQueryString(p: Params, overrides: Record<string, string | undefined> = {}): string {
  const out = new URLSearchParams();
  for (const k of ['market', 'grade', 'model', 'from', 'to', 'page']) {
    const v = k in overrides ? overrides[k] : get(p, k);
    if (v) out.set(k, v);
  }
  const s = out.toString();
  return s ? `?${s}` : '';
}

/** Rows per page on /results and /api/results. */
export const RESULTS_PAGE_SIZE = 50;
