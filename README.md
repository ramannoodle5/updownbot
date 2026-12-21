# DexUp

DexUp publishes graded **UP/DOWN callouts** for Polymarket's Bitcoin 5-minute and 15-minute markets,
and sells live access through a subscription website.

- The **engine** watches Binance, Coinbase and Bybit in real time, builds 1-second bars, runs 31
  indicators and a calibrated model, and grades each window A+, A or B. It publishes a call only
  when the price on Polymarket still leaves an edge ("worth it up to"). Calls are held to
  settlement, never changed or withdrawn, and the record is append-only, with a daily hash
  published to GitHub.
- The **website** shows the live chart and callouts to Pro subscribers (DexUp is paid only: there
  is no unpaid tier), and the full public track record at `/results` to everyone.
- Until the launch gate passes, everything runs in private **paper mode** (`PUBLIC_MODE=false`).

Not financial advice. Prediction markets are risky. Past results don't guarantee future results.

Design: [`docs/superpowers/specs/2026-12-13-dexup-callout-bot-design.md`](docs/superpowers/specs/2026-12-13-dexup-callout-bot-design.md).
Running it in production: **[`docs/OPERATIONS.md`](docs/OPERATIONS.md)**.

## Repo layout

npm workspaces, TypeScript everywhere, Node 24.

```
packages/core/        Pure logic shared by everything: windows, bars, indicators, model, grading,
                      worth-it filter, callout state machine, scalp shadow, hash chain.
                      Trained models live in src/models/{5m,15m}.json.
apps/engine/          Always-on Node service: feeds → runner → gateway (WebSocket /live), resolver,
                      push, daily hash, /healthz. Drizzle schema + migrations in drizzle/.
                      Dockerfile for production.
apps/web/             Next.js site: landing, dashboard (/app), results, pricing, account, /admin.
                      Supabase Auth, Stripe. Dockerfile as an alternative to Vercel.
apps/backtest/        CLI: download Binance history, build bars, train + calibrate, edge simulation.
scripts/smoke.ts      Deployment smoke test (gateway + pages).
deploy/Caddyfile      TLS proxy for the engine in docker-compose.prod.yml.
docker-compose.yml        Local Postgres for development and tests (port 5433).
docker-compose.prod.yml   Production: engine + Caddy (+ optional Postgres, optional web).
.env.example          Every environment variable, grouped and explained.
```

## Local development

Prerequisites: Node 24, Docker.

```sh
npm ci

# 1. Database: Postgres 16 on localhost:5433 (user/password/db: dexup)
docker compose up -d
cp .env.example .env            # the defaults work locally (PowerShell: Copy-Item .env.example .env)
npm run db:migrate              # creates tables, the append-only trigger and RLS (safe to re-run)

# 2. Engine: gateway ws://localhost:8080/live, health http://localhost:8081/healthz
npm run engine

# 3. Website on http://localhost:3000 (Next.js reads apps/web/.env.local, not the root .env)
cp .env.example apps/web/.env.local     # PowerShell: Copy-Item .env.example apps/web/.env.local
npm run web:dev
```

Notes:
- Binance (and Bybit) block US IP addresses. If you're in the US, set `PRIMARY_VENUES=coinbase` in
  `.env` for local development. Production runs in the EU (see `docs/OPERATIONS.md`).
- Without Supabase/Stripe keys the site still runs; sign-in and billing pages show a "configure"
  notice. To see `/admin` and paper-mode calls locally you need a Supabase project
  (`NEXT_PUBLIC_SUPABASE_*`, `SUPABASE_JWT_SECRET`) and your user id in `ADMIN_USER_IDS`.
- Fake demo data for the website: `node apps/web/scripts/seed-demo.mjs postgres://dexup:dexup@localhost:5433/dexup_demo`
  (use a separate database, never production).

## Tests

```sh
npm test                        # all unit tests (Vitest); database tests are skipped
npm run typecheck               # every workspace + scripts
npm run -w web e2e              # Playwright smoke tests for the website
npx vitest run apps/engine/test/gateway.test.ts   # one file
```

Including the database tests (they need the local Postgres from `docker compose up -d`):

```sh
# bash / Git Bash
DATABASE_URL=postgres://dexup:dexup@localhost:5433/dexup npm test
```

```powershell
# PowerShell
$env:DATABASE_URL = 'postgres://dexup:dexup@localhost:5433/dexup'; npm test
```

## Useful scripts

| Command | What it does |
|---|---|
| `npm run db:migrate` | Applies pending migrations to `DATABASE_URL` (idempotent) |
| `npm run engine` | Runs the engine with the root `.env` |
| `npm run web:dev` / `npm run web:build` | Next.js dev server / production build |
| `npm run smoke -- --gateway wss://live.<domain>/live --site https://<domain>` | Checks a deployment |
| `npm run -w @dexup/backtest train -- --kind 5m` | Retrains a model (see `apps/backtest/README.md`) |
| `npm run -w @dexup/engine db:generate` | Generates a migration after changing `apps/engine/src/db/schema.ts` |

**Adding a database table?** Its migration must also enable row level security
(`ALTER TABLE <name> ENABLE ROW LEVEL SECURITY`, in a custom migration:
`npx drizzle-kit generate --custom` from `apps/engine`). Supabase serves every `public` table to
anyone holding the browser's anon key unless RLS is on. `apps/engine/test/migrate.test.ts` fails for
any table without it.

Secrets come only from environment variables. Never commit `.env`.
