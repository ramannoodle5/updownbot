/** Test helper: a fetch stub that routes by URL and records every call. */
export type Route = (url: URL) => { status?: number; body: unknown } | undefined;

export function stubFetch(route: Route): typeof fetch & { calls: string[] } {
  const calls: string[] = [];
  const f = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    calls.push(url.toString());
    const r = route(url);
    if (!r) return new Response('not found', { status: 404 });
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch & { calls: string[] };
  f.calls = calls;
  return f;
}

/** A Gamma `/markets?slug=` item for an Up/Down market. */
export function gammaItem(slug: string, outcome: 'UP' | 'DOWN' | 'VOID' | null, up = '111', down = '222') {
  const prices = outcome === 'UP' ? ['1', '0'] : outcome === 'DOWN' ? ['0', '1'] : outcome === 'VOID' ? ['0.5', '0.5'] : ['0.53', '0.47'];
  return {
    slug,
    outcomes: JSON.stringify(['Up', 'Down']),
    clobTokenIds: JSON.stringify([up, down]),
    outcomePrices: JSON.stringify(prices),
    closed: outcome !== null,
  };
}
