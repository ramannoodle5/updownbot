# DexUp engine. Build from the repo root:
#   docker build -f apps/engine/Dockerfile -t dexup-engine .
# On start it applies the database migrations (idempotent), then runs the engine with tsx.
# Ports: 8080 = WebSocket gateway (/live), 8081 = /healthz. Config comes only from env vars.

# 1. Dependencies for the engine workspace (and @dexup/core, which it links).
FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# npm ci checks the lockfile against every workspace manifest, so all of them are copied.
COPY packages/core/package.json packages/core/
COPY apps/engine/package.json apps/engine/
COPY apps/web/package.json apps/web/
COPY apps/backtest/package.json apps/backtest/
RUN npm ci -w @dexup/engine --no-audit --no-fund && npm cache clean --force

# 2. Runtime: dependencies plus TypeScript sources (run directly by tsx, no compile step).
FROM node:24-slim
ENV NODE_ENV=production \
    GATEWAY_PORT=8080 \
    HEALTH_PORT=8081
WORKDIR /app
COPY --from=deps /app /app
COPY tsconfig.base.json ./
COPY packages/core packages/core
COPY apps/engine apps/engine
USER node
WORKDIR /app/apps/engine
EXPOSE 8080 8081
# 200 only while every primary feed is fresh (<= 3 s); 503 otherwise.
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.HEALTH_PORT||8081)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# `exec` replaces the shell, so node is PID 1 and SIGTERM reaches the engine's graceful shutdown.
CMD ["sh", "-c", "node --import tsx src/db/migrate.ts && exec node --import tsx src/main.ts"]
