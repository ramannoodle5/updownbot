// Creates and fills a throwaway DEMO database so the site can be previewed with realistic data.
// Usage: node apps/web/scripts/seed-demo.mjs postgres://dexup:dexup@localhost:5433/dexup_demo
// Refuses any database whose name does not contain "demo". Never point this at a real database.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';

const url = process.argv[2] ?? process.env.DEMO_DATABASE_URL;
if (!url) throw new Error('pass the demo database URL');
const dbName = new URL(url).pathname.slice(1);
if (!/demo/i.test(dbName)) throw new Error(`refusing to seed "${dbName}": name must contain "demo"`);

const admin = postgres(url.replace(/\/[^/]+$/, '/postgres'), { max: 1, onnotice: () => {} });
await admin.unsafe(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
await admin.unsafe(`CREATE DATABASE ${dbName}`);
await admin.end();

const sql = postgres(url, { max: 1, onnotice: () => {} });
const migrations = join(dirname(fileURLToPath(import.meta.url)), '../../engine/drizzle');
for (const f of readdirSync(migrations).filter((f) => f.endsWith('.sql')).sort()) {
  for (const stmt of readFileSync(join(migrations, f), 'utf8').split('--> statement-breakpoint')) {
    if (stmt.trim()) await sql.unsafe(stmt);
  }
}

// Deterministic PRNG so screenshots are stable.
let seed = 42;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);

const now = Math.floor(Date.now() / 1000);
const REASONS = [
  'Heavy buying across exchanges (+2.1σ)', 'Price above its session average', 'RSI reclaimed 50',
  'Sellers stepping back on Coinbase', 'Trend lines pointing up', 'Momentum turning down',
  'Order book leaning to the buy side', 'Futures buyers leading spot', 'Price far below the price to beat',
];
const RATE = { 'A+': 0.73, A: 0.67, B: 0.6 };
const rows = [];
for (let i = 0; i < 420; i++) {
  const kind = rnd() < 0.62 ? '5m' : '15m';
  const len = kind === '5m' ? 300 : 900;
  const end = Math.floor((now - 1200 - i * 1500 - rnd() * 600) / len) * len;
  const start = end - len;
  const pub = start + 5 + Math.floor(rnd() * (kind === '5m' ? 200 : 600));
  const g = rnd();
  const grade = g < 0.22 ? 'A+' : g < 0.58 ? 'A' : 'B';
  const p = grade === 'A+' ? 0.7 + rnd() * 0.08 : grade === 'A' ? 0.64 + rnd() * 0.06 : 0.58 + rnd() * 0.06;
  const ask = Math.max(0.35, p - 0.05 - rnd() * 0.14);
  const fill = Math.min(0.95, ask + rnd() * 0.02);
  const r = rnd();
  const outcome = r < 0.012 ? 'VOID' : r < 0.012 + RATE[grade] ? 'WIN' : 'LOSS';
  // ~2% of calls get no 10 s fill: the engine then leaves entry_fill and pnl_usd null (excluded from ROI).
  const noFill = rnd() < 0.02;
  const pnl = noFill ? null : outcome === 'VOID' ? 0 : outcome === 'WIN' ? +(100 / fill - 100).toFixed(2) : -100;
  const dir = rnd() < 0.52 ? 'UP' : 'DOWN';
  const reasons = [REASONS[Math.floor(rnd() * 9)], REASONS[Math.floor(rnd() * 9)], REASONS[Math.floor(rnd() * 9)]];
  rows.push({
    id: `${kind}-${start}`, kind, slug: `btc-updown-${kind}-${start}`, window_start: start, window_end: end,
    published_at: new Date(pub * 1000), direction: dir, grade, p, agree: 0.6 + rnd() * 0.3,
    reasons: JSON.stringify([...new Set(reasons)]), ask_at_publish: ask, max_price: p - 0.04 - 0.012, edge: p - ask - 0.012,
    price_to_beat: 100000 + Math.round(rnd() * 4000), model_version: i > 300 ? 'v0' : 'v1', votes: JSON.stringify({ cvd30: 1 }),
    entry_fill: noFill ? null : fill, entry_fill_at: noFill ? null : new Date((pub + 10) * 1000), outcome, resolved_at: new Date((end + 140) * 1000),
    pnl_usd: pnl, public: i < 400,
  });
}
// A few calls inside the 15-minute delay and one pending (must stay hidden from the public pages).
rows.push({ ...rows[0], id: 'fresh-1', published_at: new Date((now - 120) * 1000), outcome: null, resolved_at: null, pnl_usd: null });
const uniq = [...new Map(rows.map((r) => [r.id, r])).values()];
for (let i = 0; i < uniq.length; i += 100) {
  await sql`INSERT INTO callouts ${sql(uniq.slice(i, i + 100))}`;
}

// Scalp shadow results (admin only).
const scalps = [];
for (const r of uniq.filter((x) => x.outcome && x.outcome !== 'VOID' && x.entry_fill !== null)) {
  for (const rule of r.kind === '5m' ? ['5m-a', '5m-b'] : ['15m-a', '15m-b']) {
    const tp = rule.endsWith('a') ? 0.15 : 0.25;
    const hit = rnd() < 0.55;
    const exit = hit ? Math.min(0.99, r.entry_fill + tp) : Math.max(0.01, r.entry_fill - 0.12);
    scalps.push({ callout_id: r.id, rule_id: rule, entry: r.entry_fill, exit, reason: hit ? 'TP' : 'SL', pnl_usd: +((exit / r.entry_fill - 1) * 100 - 2).toFixed(2) });
  }
}
for (let i = 0; i < scalps.length; i += 200) await sql`INSERT INTO scalp_results ${sql(scalps.slice(i, i + 200))}`;

// Hidden C/D signals.
const hidden = Array.from({ length: 120 }, (_, i) => ({
  kind: i % 3 ? '5m' : '15m', slug: `btc-updown-5m-${now - i * 300}`, at: new Date((now - i * 290) * 1000),
  direction: rnd() < 0.5 ? 'UP' : 'DOWN', grade: rnd() < 0.5 ? 'C' : 'D', p: 0.5 + rnd() * 0.08, agree: 0.4 + rnd() * 0.2,
  edge: rnd() * 0.05, reason: rnd() < 0.5 ? 'grade below B' : 'not worth the price',
}));
await sql`INSERT INTO hidden_signals ${sql(hidden)}`;

// 1-minute bars for the last 2 hours.
let c = 101_800;
const bars = [];
for (let t = Math.floor(now / 60) * 60 - 120 * 60; t <= now; t += 60) {
  const o = c;
  c += (rnd() - 0.48) * 60;
  bars.push({ t, o, h: Math.max(o, c) + rnd() * 15, l: Math.min(o, c) - rnd() * 15, c, buy_vol: 20 + rnd() * 40, sell_vol: 20 + rnd() * 40 });
}
await sql`INSERT INTO bars_1m ${sql(bars)}`;

// Daily fingerprints.
const days = Array.from({ length: 7 }, (_, i) => new Date((now - (i + 1) * 86400) * 1000).toISOString().slice(0, 10));
let prev = '0'.repeat(64);
for (const day of days.reverse()) {
  const hash = Array.from({ length: 64 }, () => '0123456789abcdef'[Math.floor(rnd() * 16)]).join('');
  await sql`INSERT INTO daily_hashes ${sql({ day, prev_hash: prev, hash, count: 50 + Math.floor(rnd() * 20), github_url: `https://github.com/dexup/record/blob/main/${day}.json` })}`;
  prev = hash;
}

await sql`INSERT INTO engine_state ${sql([
  { key: 'kill_switch', value: sql.json(false) },
  // Engine contract: both keys are rewritten every 5 s.
  { key: 'feed_health', value: sql.json({ 'binance-fut': Date.now() - 180, coinbase: Date.now() - 420, bybit: Date.now() - 950, 'binance-spot': null }) },
  { key: 'engine_heartbeat', value: sql.json({ at: Date.now(), healthy: true, publicMode: false }) },
])}`;

console.log(`seeded ${dbName}: ${uniq.length} callouts, ${scalps.length} scalps, ${bars.length} bars`);
await sql.end();
