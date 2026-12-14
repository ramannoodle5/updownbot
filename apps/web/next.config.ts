import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // NEXT_DIST_DIR (e.g. .next/e2e) builds and serves a production copy beside a running `next dev`,
  // which keeps its own state in .next/dev. Unset: the default .next.
  distDir: process.env.NEXT_DIST_DIR || '.next',
  cacheComponents: true,
  partialPrefetching: true,
  // @dexup/core and the engine's Drizzle schema are consumed as TypeScript source.
  transpilePackages: ['@dexup/core'],
  turbopack: {
    rules: {
      '*.css': {
        loaders: ['@tailwindcss/turbopack'],
        as: '*.css',
      },
    },
  },
};

export default nextConfig;
