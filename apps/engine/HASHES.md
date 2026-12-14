# Daily callout hashes: how to verify

Every day at 00:05 UTC the engine hashes the previous UTC day's **public** callouts. Each day's hash
chains onto the previous day's hash, and the result is committed to the public GitHub repo as
`hashes/YYYY-MM-DD.txt`:

```
hash: <sha256 hex>
prev: <previous day's hash, or GENESIS for the first day>
count: <number of callouts hashed>
```

Code: `apps/engine/src/hashPublisher.ts` (`HASHED_FIELDS`, `hashRows`) and
`packages/core/src/hashchain.ts` (`dayHash`, `canonicalJSON`).

## What is hashed

These are all the callouts with `public = true` whose `published_at` falls in that UTC day
(`[day 00:00:00Z, next day 00:00:00Z)`). Each callout contributes exactly these fields, using
the API/JSON names:

| field | meaning |
|---|---|
| `id` | callout id (= market slug, e.g. `btc-updown-5m-1765584000`) |
| `kind` | `5m` or `15m` |
| `slug` | Polymarket market slug |
| `windowStart`, `windowEnd` | window bounds, unix seconds |
| `publishedAt` | publish time, ISO-8601 UTC with milliseconds (`2026-12-14T10:00:05.000Z`) |
| `direction` | `UP` or `DOWN` |
| `grade` | `A+`, `A` or `B` |
| `p` | win probability of the called side |
| `agree` | number of agreeing indicators |
| `reasons` | array of reason strings, in order |
| `askAtPublish` | best ask at publish |
| `maxPrice` | "worth it up to" price |
| `edge` | edge at publish |
| `priceToBeat` | price to beat |
| `modelVersion` | model version string |
| `votes` | object: indicator id → vote |
| `public` | always `true` here |
| `entryFill` | average fill of the $100 buy 10 s after publish, or `null` |
| `entryFillAt` | when that fill was taken (ISO-8601 as above), or `null` |

The outcome fields (`outcome`, `resolvedAt`, `pnlUsd`) are **not** hashed. The hash covers each
call as published, so a call still pending at 00:05 UTC hashes the same as it will once it
settles. Its result can be checked separately against the Polymarket market. This list is
fixed: columns added later are never hashed for past days.

## Computing a day's hash

1. Take the day's public callouts with the fields above. Sort them by `id` (plain string order,
   comparing UTF-16 code units).
2. Serialize the sorted array as **canonical JSON**:
   - object keys sorted at every level;
   - no whitespace;
   - arrays keep their order;
   - strings escaped as JSON.stringify does;
   - numbers written as JavaScript writes them: `100000`, not `100000.0`; `0.52`; shortest
     round-trip form;
   - dates as the ISO strings above.
3. `hash = sha256_hex(prev + "\n" + canonicalJSON)`, where `prev` is the previous day's hash, or
   the literal `GENESIS` for the first day. A day with no callouts hashes the empty array `[]`.
4. Compare the result with `hash:` in `hashes/YYYY-MM-DD.txt`, and check that its `prev:` equals
   the previous file's `hash:`.

Python example for step 3. `json.dumps` matches the canonical form for these values as long as
integral prices are ints, not floats:

```python
import hashlib, json
canon = json.dumps(sorted(rows, key=lambda r: r["id"]), sort_keys=True, separators=(",", ":"), ensure_ascii=False)
print(hashlib.sha256((prev + "\n" + canon).encode()).hexdigest())
```

The engine's test suite pins one known value: `apps/engine/test/hashPublisher.test.ts`
(`PINNED_HASH`), reproduced with the snippet above.
