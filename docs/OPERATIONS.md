# DexUp operations runbook

This is the owner's guide to setting up, running and looking after DexUp. It assumes no prior
DevOps experience. Commands are typed on the server over SSH unless it says otherwise.

## What runs where

| Piece | Where | What it does |
|---|---|---|
| **Engine** (`apps/engine`) | A small Linux server in the EU, in Docker | Reads exchange feeds, makes callouts, serves live data at `wss://live.<domain>/live`, settles results, sends push alerts, publishes the daily hash |
| **Website** (`apps/web`) | Vercel (or the same server, optional) | Landing page, dashboard, results, pricing, accounts, Stripe checkout, `/admin` |
| **Database** | Supabase Postgres (or Postgres on the server, optional) | Callouts, results, bars, users' plans |
| **Sign-in** | Supabase Auth | Email magic link and Google |
| **Payments** | Stripe | Checkout, subscriptions, customer portal |
| **Hash record** | A public GitHub repo | One file per day proving the record was not edited later |

### Why the engine must run in the EU (not the US)

Binance blocks US IP addresses: its futures and spot APIs answer **HTTP 451 "restricted location"**
from US servers (we saw exactly this when testing the engine from a US connection). Binance
futures is one of the two primary feeds, so from a US server the engine would keep calling
nothing. Pick an EU region instead, such as **Frankfurt, Nuremberg/Falkenstein or Amsterdam**. Those
are also close to Binance's and Polymarket's servers, which keeps latency low. Don't use the UK
or the US. For example, a Hetzner Cloud **CX22** in **Falkenstein or Nuremberg** (about €5/month) is
plenty. Create the Supabase project and pick the Vercel function region in the same area
(Frankfurt, `eu-central-1` / `fra1`).

---

## 1. First-time setup

Work through these in order. Keep a password manager note open: you'll collect about 15 values
along the way, and they all end up in `.env` on the server and in Vercel's settings.
`.env.example` at the repo root lists every one, with where it comes from.

### 1.1 Domain

Buy a domain (e.g. `dexup.app`). You will create two DNS records later:
- `dexup.app` (and `www`): points to Vercel (step 1.9 tells you the values).
- `live.dexup.app`: an **A record** to your server's IPv4 address (step 1.8).

### 1.2 Supabase (database and sign-in)

1. Create a project at supabase.com. Region: **Central EU (Frankfurt)**. Save the database password.
2. **Connection strings** (Project Settings → Database → Connection string, or the "Connect" button):
   - **Session pooler** string (port 5432) → the engine's `DATABASE_URL` on the server. The "direct
     connection" is IPv6-only, and Docker containers usually can't reach IPv6.
   - **Transaction pooler** string (port 6543) → the website's `DATABASE_URL` in Vercel.
   Put your database password into both.
3. **API keys** (Project Settings → API): the Project URL → `NEXT_PUBLIC_SUPABASE_URL`, and the `anon`
   (public / "publishable") key → `NEXT_PUBLIC_SUPABASE_ANON_KEY`. You do **not** need the
   service-role key.
4. **JWT secret** (Project Settings → JWT Keys): copy the **Legacy JWT secret** → `SUPABASE_JWT_SECRET`.
   Read "Supabase JWT signing" below **before** you change anything on that page.
5. **Auth URLs** (Authentication → URL Configuration):
   - Site URL: `https://dexup.app`
   - Redirect URLs: add `https://dexup.app/auth/callback**` (and `http://localhost:3000/auth/callback**`
     for local development).
6. **Email sign-in**: on by default. Supabase's built-in mailer only sends a few emails per hour, so before
   launch set up your own SMTP (Authentication → Emails → SMTP Settings, e.g. Resend or Postmark).
7. **Google sign-in** (optional): Authentication → Sign In / Providers → Google. Create an OAuth client
   in Google Cloud Console (type "Web application") with the redirect URI Supabase shows you
   (`https://<project-ref>.supabase.co/auth/v1/callback`), then paste the client id and secret into Supabase.
8. **Data API**: DexUp never uses Supabase's auto-generated REST API. The migrations turn on row level
   security for every table, which locks that API out. For belt and braces, you can also switch the
   Data API off (Project Settings → Data API → untick "Enable Data API") or remove `public` from the
   exposed schemas.

#### Supabase JWT signing (required setting, known limitation)

The engine checks each signed-in user's token with **HS256 and `SUPABASE_JWT_SECRET`**. Newer
Supabase projects can sign tokens with **asymmetric keys** (ECC P-256 or RSA) instead. If yours
does, the engine rejects every signed-in user: Pro subscribers silently get the free, 15-minute-late
feed, and admins can't see paper-mode calls.

- In Project Settings → JWT Keys, the **current** signing key must be the **Legacy JWT secret** or a
  **Shared Secret (HS256)** key. Its secret goes in `SUPABASE_JWT_SECRET`.
- Do **not** rotate to an ECC/RSA key. If the project was created with one as current, create a
  shared-secret (HS256) key, make it current, and copy its secret.
- How to check: sign in as a Pro or admin user and open `/app`. If live callouts and scans show, it
  works. If the dashboard says you're on the free/delayed feed, the key type is wrong.
- Supporting asymmetric keys means changing the engine to verify against Supabase's JWKS URL. That
  isn't built yet.

### 1.3 Create the database tables

On your own computer, from the repo folder (needs Node 24):

```sh
npm ci
DATABASE_URL='<session pooler string>' npm run db:migrate
```

You should see `[migrate] applied 3 migration(s)`. Running it again prints `database is up to date`.
It is safe to run any time. The engine container also runs it every time it starts.

### 1.4 Stripe (payments)

Start in **test mode** (the toggle in the Stripe dashboard) and switch to live keys only at launch.

1. **Product**: Product catalog → Add product "DexUp Pro". Add two **recurring** prices: monthly, and
   yearly (at a discount). Copy each price id (`price_…`) → `STRIPE_PRICE_PRO_MONTHLY`,
   `STRIPE_PRICE_PRO_YEARLY`.
2. **API key**: Developers → API keys → Secret key → `STRIPE_SECRET_KEY`.
3. **Webhook**: Developers → Webhooks → Add endpoint
   - URL: `https://dexup.app/api/stripe/webhook`
   - Events: `checkout.session.completed`, `customer.subscription.created`,
     `customer.subscription.updated`, `customer.subscription.deleted`
   - Copy the endpoint's **Signing secret** (`whsec_…`) → `STRIPE_WEBHOOK_SECRET`.
4. **Customer portal**: Settings → Billing → Customer portal → activate it, and allow customers to
   cancel and to update their payment method. The "Manage subscription" button on `/account` opens it.
5. Test mode and live mode have **separate** keys, prices and webhooks. Redo steps 1–4 in live mode
   when you launch.

For local testing: `stripe listen --forward-to localhost:3000/api/stripe/webhook` prints a
`whsec_…` to use locally.

### 1.5 Push alerts (VAPID keys)

```sh
npx web-push generate-vapid-keys
```

Public key → `VAPID_PUBLIC_KEY` **and** `NEXT_PUBLIC_VAPID_PUBLIC_KEY` (same value). Private key →
`VAPID_PRIVATE_KEY` (secret). `VAPID_SUBJECT=mailto:you@dexup.app`. Generate them once. If you change
them later, every user has to turn alerts on again.

### 1.6 GitHub hash repo (public proof of the record)

1. Create a **public** repo, e.g. `yourname/dexup-hashes`, with a README (so it has a default branch).
   Optionally copy `apps/engine/HASHES.md` into it, so anyone can see how to verify.
2. Create a token: GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained
   tokens** → Generate. Repository access: **Only select repositories** → the hash repo. Permissions:
   **Contents: Read and write**. Set an expiry and put a calendar reminder a week before it.
3. `GITHUB_TOKEN=<token>`, `HASH_REPO=yourname/dexup-hashes`.

Every day at 00:05 UTC the engine commits `hashes/YYYY-MM-DD.txt`. If GitHub is down or the token
has expired, the hash is still saved in the database and pushed on a later run once it works again.

### 1.7 Your admin account

After the website is up (1.9), sign in once. Then go to Supabase → Authentication → Users, open your
user, and copy the **User UID** → `ADMIN_USER_IDS` (comma-separate several). Set it on **both** the
server (`.env`, then restart the engine) and Vercel (then redeploy). `/admin` now opens for you.

### 1.8 The engine server

1. Create the server: Hetzner Cloud → Ubuntu 24.04, **CX22**, location **Falkenstein or Nuremberg**,
   with your SSH key. Note its IPv4 address and add the DNS **A record** `live.dexup.app → <IPv4>`.
2. Firewall (Hetzner Cloud Firewall, or `ufw`): allow inbound **22, 80, 443** only.
3. Install Docker (as root):
   ```sh
   curl -fsSL https://get.docker.com | sh
   ```
4. Get the code and configure it:
   ```sh
   git clone <your repo url> /opt/dexup && cd /opt/dexup
   cp .env.example .env && nano .env
   ```
   Fill in the SHARED and ENGINE sections. Set `LIVE_DOMAIN=live.dexup.app`, and
   `DATABASE_URL=<session pooler string>`. Keep `PUBLIC_MODE=false`.
5. Start it:
   ```sh
   docker compose -f docker-compose.prod.yml up -d --build
   ```
   This builds the engine image, applies migrations, starts the engine, and starts Caddy, which gets
   an HTTPS certificate for `live.dexup.app` automatically (the DNS record must already point here).
6. Check it:
   ```sh
   docker compose -f docker-compose.prod.yml ps        # engine should become "healthy" within ~2 min
   curl https://live.dexup.app/healthz                 # {"healthy":true}
   ```

**Everything on one server (no Supabase database, no Vercel)**: add `--profile localdb` (Postgres on
the server, with `POSTGRES_PASSWORD` set and `DATABASE_URL=postgres://dexup:<password>@postgres:5432/dexup`)
and/or `--profile web` (the website, with `SITE_DOMAIN` set and its block in `deploy/Caddyfile`
uncommented). You still need Supabase for sign-in. Use the same profiles on every later
`docker compose` command.

### 1.9 The website on Vercel

1. vercel.com → Add New → Project → import the GitHub repo.
2. Settings:
   - **Root Directory**: `apps/web`. Leave "Include files outside the root directory" **on**: the site
     uses `packages/core` and the engine's database schema.
   - Framework: Next.js (auto-detected).
   - **Install Command**: `cd ../.. && npm ci` (installs the whole npm workspace).
   - **Build Command**: `npm run build` (runs `next build`).
   - Node.js version: 24.x. Function region: Frankfurt (`fra1`), next to the database.
3. **Environment variables** (Production, and Preview if you use it):
   `DATABASE_URL` (transaction pooler), `PUBLIC_MODE=false`, `ADMIN_USER_IDS`,
   `NEXT_PUBLIC_SITE_URL=https://dexup.app`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
   `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_PRO_MONTHLY`, `STRIPE_PRICE_PRO_YEARLY`,
   `NEXT_PUBLIC_LIVE_URL=wss://live.dexup.app/live`, `NEXT_PUBLIC_VAPID_PUBLIC_KEY`.
   `NEXT_PUBLIC_*` values are baked in when the site builds, so **redeploy** after changing any of them.
4. Deploy, then Settings → Domains → add `dexup.app` and `www.dexup.app`, and create the DNS records
   Vercel shows you.

Alternative without Vercel: `apps/web/Dockerfile` (see the comments at its top), or `--profile web` above.

### 1.10 Smoke test

From your computer, with `SUPABASE_JWT_SECRET` and `ADMIN_USER_IDS` in your local `.env` (or pass
`--token <an admin's access token>`):

```sh
npm run smoke -- --gateway wss://live.dexup.app/live --site https://dexup.app
```

It checks that `/`, `/results` and `/pricing` return 200. Then it connects as admin and waits up to
15 minutes for a snapshot, 60 live bars, both markets' windows, a scan and healthy feeds. It ends with
`PASS`, or `FAIL` plus a list of what was missing.

---

## 2. Day to day

All commands below are run in `/opt/dexup` on the server. `dc` is short for
`docker compose -f docker-compose.prod.yml` (add your `--profile` flags if you use them). You can
make it an alias: `alias dc='docker compose -f /opt/dexup/docker-compose.prod.yml'`.

| Task | Command |
|---|---|
| Status | `dc ps` (engine should say `healthy`) |
| Start everything | `dc up -d` |
| Stop everything | `dc down` (data is kept; the database is in a volume or Supabase) |
| Restart the engine (e.g. after editing `.env`) | `dc up -d engine` (recreates it with the new `.env`) |
| Update to the latest code | `git pull && dc up -d --build` |
| Live logs | `dc logs -f engine` |
| Logs from the last hour | `dc logs --since 1h engine` |
| Health from anywhere | `curl https://live.dexup.app/healthz` |

The engine restarts by itself if it crashes or the server reboots (`restart: always`). On
restart it resumes any callout already published for the current window. It never posts a second
one. Stopping takes up to ~10 seconds while it saves its last bars.

**Monitoring**: add `https://live.dexup.app/healthz` to a free uptime monitor (e.g. UptimeRobot or
Better Stack) and alert on anything other than 200. `/admin` also shows feed health and the engine
heartbeat.

### Logs

- Engine: `dc logs -f engine`. Each line starts with where it came from: `[engine]`, `[feeds]`,
  `[runner]`, `[gateway]`, `[resolver]`, `[push]`, `[hash]`, `[migrate]`. Docker keeps about 200 MB of
  engine logs and deletes the oldest automatically.
- Website: Vercel → your project → Logs.
- Payments: Stripe → Developers → Webhooks → your endpoint shows each delivery and whether it succeeded.

---

## 3. The kill switch

On `/admin`, **"Stop all callouts"** stops new callouts within about 5 seconds. Calls already
published are still tracked and settled, and the chart and feeds keep running. **"Resume
callouts"** turns it back on. It is stored in the database, so it survives restarts. Use it
when something looks wrong: odd prices, a feed misbehaving, or a big news event you don't trust the
model through.

If `/admin` itself is unreachable: `dc stop engine` stops everything live (the website stays up and
shows history). `dc start engine` brings it back.

---

## 4. Paper mode and the launch gate

`PUBLIC_MODE=false` (the default) is **private paper mode**. The engine makes real callouts, records
them and settles them, but only admins can see them. Paper-mode calls stay private for good. They
are never shown to users or hashed, even after launch.

**The launch gate** (spec §7) is shown on `/admin`. Every shown grade (A+, A and B) must pass all of:

1. **At least 100 settled live calls** (VOIDs don't count), over **at least 2 weeks** of running.
2. Its **90% confidence interval** for win rate (Wilson) **overlaps its band**: A+ 70–100%, A 64–70%,
   B 58–64%. This shows the grade means what it says.
3. **Simulated ROI is positive**: buying $100 at the real order-book price 10 seconds after each call
   made money overall.

**Only when every grade shows PASS**, and you've done the "Before you charge money" checklist below:

1. Set `PUBLIC_MODE=true` in `.env` on the server, then `dc up -d engine`.
2. Set `PUBLIC_MODE=true` in Vercel, then redeploy.
3. Run the smoke test again.

Both places must match. If the gate fails, don't launch as-is: retrain (section 5) or keep paper
trading. To go back to private at any time, set both back to `false` the same way.

---

## 5. Retraining the model

The model files are `packages/core/src/models/5m.json` and `15m.json`, committed to the repo. Train
on your own computer (it needs a lot of disk space and CPU), not on the server. Full details are in
`apps/backtest/README.md`.

```sh
# 1. Download a year of Binance history (skips files you already have)
npm run -w @dexup/backtest download -- --from 2025-12-01 --to 2026-12-01
# 2. Build 1-second bars
npm run -w @dexup/backtest bars -- --from 2025-12-01 --to 2026-12-01
# 3. Train and calibrate both models (writes the model JSON and a report in apps/backtest/reports/)
npm run -w @dexup/backtest train -- --kind 5m
npm run -w @dexup/backtest train -- --kind 15m
# 4. Check our labels and the edge against real Polymarket results
npm run -w @dexup/backtest verify-labels -- --kind 5m --hours 6
npm run -w @dexup/backtest edge-sim -- --kind 5m --hours 6
```

Read the report. Ship the new model only if its per-grade win rates and simulated ROI hold up. Then
commit the two JSON files, push, and on the server run `git pull && dc up -d --build engine`. `/admin`
shows the new model version. Each callout records the model version that made it.

---

## 6. Backups

- **Supabase**: paid plans take daily backups (Database → Backups). The free plan doesn't, so either
  upgrade before launch or run your own dump.
- **Your own dump** (works for Supabase and for `--profile localdb`). Run it on the server and keep
  copies off the server too:
  ```sh
  mkdir -p /opt/dexup-backups
  # Supabase / any reachable database (use the session pooler string):
  docker run --rm -e DATABASE_URL postgres:16 sh -c 'pg_dump "$DATABASE_URL" -Fc' \
    > /opt/dexup-backups/dexup-$(date +%F).dump
  # Postgres on the server (--profile localdb):
  dc exec -T postgres pg_dump -U dexup -Fc dexup > /opt/dexup-backups/dexup-$(date +%F).dump
  ```
  For a nightly backup, put the right line in `crontab -e`, e.g.
  `30 3 * * * cd /opt/dexup && set -a && . ./.env && <the command>`, and delete dumps older than
  30 days with `find /opt/dexup-backups -mtime +30 -delete`.
- **Restore** into an empty database: `pg_restore --no-owner -d '<DATABASE_URL>' dexup-YYYY-MM-DD.dump`.
- The callouts table is append-only: the database itself refuses to edit or delete a published
  call. The daily hashes on GitHub let anyone check that the record was never changed.

---

## 7. When feeds go stale

**Symptoms**: `/admin` shows a feed in red, `curl https://live.dexup.app/healthz` returns 503
`{"healthy":false}`, the logs say `[runner] feeds UNHEALTHY`, and `dc ps` shows `unhealthy`. **No
callouts are made while any primary feed is more than 3 seconds stale. That's deliberate.** The
engine reconnects on its own with growing back-off, and calls resume once the feeds are fresh.

What to do:

1. Look at the logs: `dc logs --since 15m engine | grep -E 'feeds|clob|runner'`. They name the venue.
2. **`HTTP 451` or "restricted location"** from Binance: the server's IP is in a blocked country.
   Move the engine to an EU server (see the top of this page).
3. **One exchange is down** (check its status page or X account): wait. If it's down for hours,
   switch to a different primary for now. Set `PRIMARY_VENUES=binance-fut,bybit` in `.env`, then
   `dc up -d engine`. Switch back afterwards.
4. **Everything stale at once**: the server's network or clock. Check `timedatectl` (should say
   "System clock synchronized: yes"), then `dc restart engine`.
5. **Polymarket book unreadable** (logs from `[clob]`): no calls either. Nothing to do but wait;
   check status.polymarket.com.
6. If you don't trust what's happening, flip the **kill switch** (section 3) and investigate calmly.

The 1-second bars table (`bars_1s`) grows by roughly 86,400 rows a day. Keep an eye on the
database size in Supabase (Database → Usage). Older 1-second bars can be removed safely
(`DELETE FROM bars_1s WHERE t < extract(epoch from now() - interval '7 days')`). The chart only
needs the last few days, and 1-minute bars are kept separately.

---

## 8. Before you charge money

Don't turn on live Stripe keys until every box is ticked.

- [ ] **The launch gate passed** on `/admin` for every shown grade (section 4), over at least 2 weeks.
- [ ] **Legal pages reviewed by a lawyer**: `/terms`, `/privacy` and `/disclaimer` are drafts written
      by the builder, not legal advice. Have a lawyer who knows financial-information and gambling
      rules in your country review them, the marketing copy, and the refund policy.
- [ ] **Stripe account risk understood**: Stripe restricts "betting tips" and prediction-market
      businesses and may refuse, freeze or close the account, possibly holding funds. Describe the
      product honestly when applying ("subscription to statistical market information about Polymarket
      BTC markets; we don't place bets or hold customer funds") and apply early. Have a backup ready:
      billing sits behind a small interface (`apps/web/src/lib/payments/`), so a crypto checkout or a
      creator-subscription platform (e.g. Whop) can replace Stripe.
- [ ] **Jurisdictions**: Polymarket isn't available everywhere (for example, international Polymarket
      blocks US users, and several other countries restrict it). Decide where you'll sell.
      Say in the Terms that users are responsible for their local law. Consider blocking sign-ups
      or checkout from countries where it's clearly not allowed, and check the rules on selling
      betting-related tips where **you** are based.
- [ ] **Disclaimer visible**: "Not financial advice. Prediction markets are risky. Past results don't
      guarantee future results." on the landing page, the dashboard footer and share cards.
- [ ] **Every marketing stat links to `/results`**, with no cherry-picked screenshots.
- [ ] Stripe **live mode** set up again (product, prices, webhook, portal; section 1.4) and the live
      keys and price ids are in Vercel. Make one real purchase with your own card, then refund it.
- [ ] Supabase: your own SMTP for sign-in emails, the Redirect URLs set, the JWT key is HS256
      (section 1.2), and backups are on.
- [ ] The uptime monitor on `/healthz` alerts you, and you've tried the kill switch once.
- [ ] Hashes are appearing daily in the GitHub repo, and the token's expiry is in your calendar.
