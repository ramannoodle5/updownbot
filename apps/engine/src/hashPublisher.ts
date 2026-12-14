import { dayHash } from '@dexup/core/node';
import type { CalloutRow } from './db/repo.ts';

export const GENESIS = 'GENESIS';
/** Minutes past midnight UTC when yesterday's hash is published. */
const RUN_AT_MIN = 5;
const DAY_MS = 86_400_000;
const GITHUB_API = 'https://api.github.com';
const GITHUB_TIMEOUT_MS = 15_000;

export interface DailyHashRow {
  day: string;
  prevHash: string;
  hash: string;
  count: number;
  githubUrl: string | null;
}

export interface GithubClient {
  /** Commits `content` at `path` and returns the file's html_url. */
  putFile(path: string, content: string, message: string): Promise<string>;
}

export interface HashPublisherDeps {
  lastDailyHash(): Promise<DailyHashRow | null>;
  /** Public callouts published on this UTC day. */
  calloutsForDay(day: string): Promise<CalloutRow[]>;
  insertDailyHash(row: DailyHashRow): Promise<void>;
  /** Stored days whose GitHub commit has not succeeded yet, oldest first. */
  unpublishedHashes(): Promise<DailyHashRow[]>;
  setDailyHashUrl(day: string, url: string): Promise<void>;
  /** Null when GITHUB_TOKEN or HASH_REPO is unset: hashes are stored in the DB only. */
  github: GithubClient | null;
  nowMs?: () => number;
  /** false: no timers (tests call publishDue). */
  schedule?: boolean;
  log?: (msg: string) => void;
}

/**
 * The exact callout fields a day's hash covers (see apps/engine/HASHES.md). Fixed forever: a
 * new column must never change an old day's hash. It is the call as published plus its 10 s
 * entry fill (set once, seconds after publishing); outcome, resolvedAt and pnlUsd are left out,
 * so a call still pending at 00:05 UTC hashes the same as once it settles.
 */
export const HASHED_FIELDS = [
  'id', 'kind', 'slug', 'windowStart', 'windowEnd', 'publishedAt', 'direction', 'grade', 'p', 'agree', 'reasons',
  'askAtPublish', 'maxPrice', 'edge', 'priceToBeat', 'modelVersion', 'votes', 'public', 'entryFill', 'entryFillAt',
] as const satisfies readonly (keyof CalloutRow)[];

/** Rows as hashed: only HASHED_FIELDS. Date columns stay Date objects (canonicalJSON → ISO-8601). */
export function hashRows(rows: CalloutRow[]): object[] {
  return rows.map((r) => Object.fromEntries(HASHED_FIELDS.map((k) => [k, r[k]])));
}

export function dayFile(hash: string, prev: string, count: number): string {
  return `hash: ${hash}\nprev: ${prev}\ncount: ${count}\n`;
}

const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const nextDay = (day: string): string => isoDay(Date.parse(`${day}T00:00:00Z`) + DAY_MS);

/** The latest day whose hash is due: yesterday from 00:05 UTC, else the day before. */
function dueDay(nowMs: number): string {
  return isoDay(nowMs - RUN_AT_MIN * 60_000 - DAY_MS);
}

/** Milliseconds until the next 00:05 UTC (a full day when it is exactly 00:05). */
export function msUntilNextRun(nowMs: number): number {
  const into = (nowMs - RUN_AT_MIN * 60_000) % DAY_MS;
  return DAY_MS - (into < 0 ? into + DAY_MS : into);
}

const errMsg = (err: unknown): string => (err as Error)?.message ?? String(err);

/**
 * Daily hash chain (§5.7): at 00:05 UTC, hashes yesterday's public callouts onto the previous
 * day's hash (GENESIS first), stores it, then commits hashes/YYYY-MM-DD.txt to GitHub and keeps
 * the html_url. Missed days are caught up in order; a failed commit is retried on the next run.
 */
export function startHashPublisher(deps: HashPublisherDeps): { publishDue(): Promise<void>; stop(): void } {
  const nowMs = deps.nowMs ?? Date.now;
  const log = deps.log ?? ((m) => console.log(`[hash] ${m}`));
  let timer: NodeJS.Timeout | null = null;
  let running = false;
  if (!deps.github) log('GITHUB_TOKEN or HASH_REPO unset: daily hashes are stored in the DB only');

  async function commit(row: DailyHashRow): Promise<void> {
    if (!deps.github) return;
    try {
      const url = await deps.github.putFile(
        `hashes/${row.day}.txt`, dayFile(row.hash, row.prevHash, row.count), `DexUp daily hash ${row.day}`,
      );
      await deps.setDailyHashUrl(row.day, url);
      log(`${row.day} committed: ${url}`);
    } catch (err) {
      log(`${row.day} GitHub commit failed (retried next run): ${errMsg(err)}`);
    }
  }

  async function publishDue(): Promise<void> {
    if (running) return;
    running = true;
    try {
      for (const row of await deps.unpublishedHashes()) await commit(row);
      const last = await deps.lastDailyHash();
      const target = dueDay(nowMs());
      let prev = last?.hash ?? GENESIS;
      for (let day = last ? nextDay(last.day) : target; day <= target; day = nextDay(day)) {
        const rows = await deps.calloutsForDay(day);
        const row: DailyHashRow = { day, prevHash: prev, hash: dayHash(prev, hashRows(rows)), count: rows.length, githubUrl: null };
        await deps.insertDailyHash(row);
        log(`${day}: ${rows.length} calls, hash ${row.hash}`);
        await commit(row);
        prev = row.hash;
      }
    } catch (err) {
      log(`publish failed: ${errMsg(err)}`);
    } finally {
      running = false;
    }
  }

  const arm = () => {
    timer = setTimeout(() => {
      void publishDue();
      arm();
    }, msUntilNextRun(nowMs()));
  };
  if (deps.schedule !== false) {
    void publishDue();
    arm();
  }
  return { publishDue, stop: () => timer && clearTimeout(timer) };
}

/** GitHub REST contents API client (PUT /repos/{owner}/{repo}/contents/{path}). */
export function githubClient(opts: { token: string; repo: string; fetch?: typeof fetch; branch?: string }): GithubClient {
  const f = opts.fetch ?? fetch;
  const headers = {
    Authorization: `Bearer ${opts.token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'dexup-engine',
  };
  return {
    async putFile(path, content, message) {
      const url = `${GITHUB_API}/repos/${opts.repo}/contents/${path}`;
      const ref = opts.branch ? `?ref=${encodeURIComponent(opts.branch)}` : '';
      const existing = await f(url + ref, { method: 'GET', headers, signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS) });
      if (existing.ok) {
        // Already committed (e.g. the DB update failed last time): reuse it if identical, never overwrite.
        const j = (await existing.json()) as { content?: string; html_url?: string };
        const same = Buffer.from(j.content ?? '', 'base64').toString('utf8') === content;
        if (!same || !j.html_url) throw new Error(`${path} already exists and differs`);
        return j.html_url;
      }
      if (existing.status !== 404) throw new Error(`GET ${path}: HTTP ${existing.status}`);
      const body: Record<string, string> = { message, content: Buffer.from(content, 'utf8').toString('base64') };
      if (opts.branch) body.branch = opts.branch;
      const res = await f(url, {
        method: 'PUT',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`PUT ${path}: HTTP ${res.status}`);
      const j = (await res.json()) as { content?: { html_url?: string } };
      if (!j.content?.html_url) throw new Error(`PUT ${path}: no html_url in response`);
      return j.content.html_url;
    },
  };
}
