# DexUp website (alternative to Vercel). Build from the repo root:
#   docker build -f apps/web/Dockerfile -t dexup-web \
#     --build-arg NEXT_PUBLIC_SUPABASE_URL=... --build-arg NEXT_PUBLIC_SUPABASE_ANON_KEY=... \
#     --build-arg NEXT_PUBLIC_VAPID_PUBLIC_KEY=... --build-arg NEXT_PUBLIC_SITE_URL=https://example.com .
# NEXT_PUBLIC_* values used in browser code are baked in at build time, so they are build args.
# Everything else (DATABASE_URL, Stripe, ADMIN_USER_IDS, PUBLIC_MODE, NEXT_PUBLIC_LIVE_URL) is read
# at runtime from the container's env.

FROM node:24-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY apps/engine/package.json apps/engine/
COPY apps/web/package.json apps/web/
COPY apps/backtest/package.json apps/backtest/
RUN npm ci -w web --no-audit --no-fund && npm cache clean --force
# The web re-exports the engine's Drizzle schema and imports @dexup/core as TypeScript source.
COPY packages/core packages/core
COPY apps/engine/src apps/engine/src
COPY apps/web apps/web
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_ANON_KEY
ARG NEXT_PUBLIC_VAPID_PUBLIC_KEY
ARG NEXT_PUBLIC_SITE_URL
ENV NEXT_PUBLIC_SUPABASE_URL=$NEXT_PUBLIC_SUPABASE_URL \
    NEXT_PUBLIC_SUPABASE_ANON_KEY=$NEXT_PUBLIC_SUPABASE_ANON_KEY \
    NEXT_PUBLIC_VAPID_PUBLIC_KEY=$NEXT_PUBLIC_VAPID_PUBLIC_KEY \
    NEXT_PUBLIC_SITE_URL=$NEXT_PUBLIC_SITE_URL
RUN npm run -w web build

FROM node:24-slim
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000
WORKDIR /app
COPY --from=build /app /app
USER node
WORKDIR /app/apps/web
EXPOSE 3000
CMD ["node", "/app/node_modules/next/dist/bin/next", "start"]
