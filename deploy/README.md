# deploy/

- `Caddyfile`: the TLS proxy used by `../docker-compose.prod.yml`. It serves `wss://LIVE_DOMAIN/live` (engine
  gateway) and `https://LIVE_DOMAIN/healthz` (engine health), with certificates from Let's Encrypt.

Container builds: `../apps/engine/Dockerfile` (engine; runs migrations on start) and
`../apps/web/Dockerfile` (website, if you don't use Vercel).

The step-by-step guide (Supabase, Stripe, VAPID, the GitHub hash repo, the server, Vercel, the launch
gate, backups, troubleshooting) is **[`../docs/OPERATIONS.md`](../docs/OPERATIONS.md)**.
