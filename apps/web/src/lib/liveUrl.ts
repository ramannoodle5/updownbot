/** Matches the engine's default GATEWAY_PORT (apps/engine/src/main.ts). */
export const DEFAULT_LIVE_URL = 'ws://localhost:8080/live';

/**
 * The engine gateway URL, read on the server at request time and passed to the dashboard, so one
 * build can point at any gateway. `env` is a parameter so the bundler does not inline the value.
 */
export function liveUrl(env: Record<string, string | undefined> = process.env): string {
  const u = env.NEXT_PUBLIC_LIVE_URL?.trim();
  return u && /^wss?:\/\//.test(u) ? u : DEFAULT_LIVE_URL;
}
