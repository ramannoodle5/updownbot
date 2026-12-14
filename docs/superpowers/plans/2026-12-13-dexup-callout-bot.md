# DexUp Callout Bot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build DexUp end to end: an always-on engine that publishes graded hold-to-settle UP/DOWN callouts for Polymarket's BTC 5m and 15m markets, plus a purple-and-black subscription website that shows those callouts on a live chart.

**Architecture:** This is an npm-workspaces TypeScript monorepo. `packages/core` holds pure, fully unit-tested logic: windows, bars, 31 indicators, model, grading, the worth-it filter, the callout state machine, the scalp shadow and the hash chain. The same code runs in `apps/engine` (live Node service on an EU server) and in `apps/backtest` (training and calibration). `apps/web` is a Next.js site. It reads history from Postgres and live events from the engine's WebSocket gateway, which checks each user's plan.

**Tech Stack:** Node 24, TypeScript 5.x, npm workspaces, Vitest, Drizzle ORM + Postgres (Supabase in production, Docker locally), `ws`, Next.js 15 (App Router) + Tailwind CSS v4, TradingView `lightweight-charts` v5, Supabase Auth, Stripe, `web-push`, `next/og` for share cards, Playwright for web smoke tests.

**Spec:** `docs/superpowers/specs/2026-12-13-dexup-callout-bot-design.md`. Read it before any task. Section numbers below (§) refer to it.

## Global Constraints

- Direction (UP/DOWN) is decided **only** from exchange data. Polymarket data may be used **only** for the worth-it filter, the entry-fill snapshot, lock-in/scalp exit prices, the price-to-beat line and outcomes (§2, §5.5).
- Label = `twapEnd >= twapStart` (Up on tie), with TWAP = 60-second average (§3).
- Grades: A+ `p ≥ 0.70 && agree ≥ 0.70`; A `p ≥ 0.64 && agree ≥ 0.62`; B `p ≥ 0.58 && agree ≥ 0.55`; else C/D, which is logged and never shown (§5.4). All thresholds live in config.
- Worth-it: `edge = p − ask − fee`, publish only if `edge ≥ minEdge` (default `0.04`); `maxPrice = p − fee − minEdge` (§5.5).
- Timing: earliest call 5 s after open; cutoff 60 s before close (5m) or 180 s (15m); at most one call per window; never flipped or withdrawn (§5.6).
- Warning when P(called side) `< 0.45` (once per call). Lock-in nudge when the called side's best bid is `≥ 0.90` (once per call) (§5.6).
- Entry for ROI/gate = average fill of a **$100** buy from the book **10 s** after publish (§5.7).
- No callouts when any primary feed is stale for more than **3000 ms**, or when the Polymarket book is unreadable (§5.1, §5.5).
- Records are append-only. No UPDATE or DELETE on published callouts, except setting outcome fields once (§5.7).
- Free tier sees callouts **15 minutes** late. Live data goes only to Pro, checked on every gateway connection (§8).
- Scalp results appear only on `/admin`, never in user-facing APIs (§5.8).
- Colors: bg `#0B0712`, surface `#140C22`, surface-2 `#1D1230`, border `#2A1C45`, accent/UP `#8B5CF6`, accent-bright `#A78BFA`, DOWN `#F43F5E`, text `#EDE9FE`, muted `#A194C7`. Tabular numerals for prices (§6.3).
- The disclaimer text "Not financial advice. Prediction markets are risky. Past results don't guarantee future results." appears on the landing page, the dashboard footer and share cards (§10).
- `PUBLIC_MODE=false` (paper mode) keeps all callouts admin-only until the owner flips it (§7 launch gate).
- Secrets come only from env vars. Commit `.env.example`, never `.env`.

## Review Focus

1. **A feed drops and reconnects mid-window.** No callout while it is stale. Bars must not double-count replayed trades after reconnect, and scanning resumes. Test: Task 10 `health.test.ts › stale then recovered` and Task 2 `aggregator.test.ts › dedupes by venue+tradeId`.
2. **The Polymarket market for a window is not listed yet, or its book is empty at open.** The state machine stays scanning, never calls without a readable ask, and respects the cutoff. Test: Task 7 `state.test.ts › no ask means no call`.
3. **The market resolves late, or is voided/50-50.** The callout stays `PENDING` and is retried. A voided market is recorded `VOID`, not `LOSS`, and is excluded from win rate. Test: Task 14 `resolver.test.ts › void market`.
4. **A browser reconnects after sleeping, or a tab was in the background.** On reconnect the gateway sends a full snapshot (active window, active callout, last 300 1m bars), so the UI never shows a stale active call. Test: Task 13 `gateway.test.ts › snapshot on connect`.
5. **A subscription lapses while connected.** A Stripe cancellation webhook marks the user free. The gateway re-checks plans every 60 s and downgrades open sockets to the delayed feed. Test: Task 13 `gateway.test.ts › downgrade on lapse`.

---

## File Structure

```
package.json                     workspaces root (scripts: test, lint, typecheck)
tsconfig.base.json
docker-compose.yml               local Postgres 16
.env.example
packages/core/src/
  config.ts                      all tunables (Global Constraints values)
  types.ts                       shared types (Trade, Bar, Window, Callout, events…)
  window.ts                      window math + slugs
  bars.ts                        trade→1s aggregator, resample, twap60
  ta/*.ts                        raw indicator math (ema.ts, rsi.ts, …) one concern per file
  indicators/registry.ts         31 Indicator definitions (id, group, label, vote)
  indicators/context.ts          FeatureContext builder
  model.ts                       features, v0 model, logistic predict, isotonic apply
  evaluate.ts                    evaluate(): p, direction, agreement, grade, reasons
  market.ts                      fee, worthIt, avgFill
  state.ts                       per-window callout state machine (pure)
  scalp.ts                       scalp shadow simulator (pure)
  hashchain.ts                   day hash
  models/*.json                  trained model specs (5m.json, 15m.json); v0 fallback in code
apps/engine/src/
  db/schema.ts, db/client.ts, db/repo.ts
  feeds/binance.ts, coinbase.ts, bybit.ts, deriv.ts, health.ts, hub.ts
  polymarket/gamma.ts, clob.ts, rtds.ts
  runner.ts                      1 Hz loop wiring core to feeds, DB and gateway
  gateway.ts                     WebSocket server (auth, plan, snapshot, delayed feed)
  resolver.ts                    outcome poller
  scalpRunner.ts                 runs shadow scalps from live bids
  hashPublisher.ts               daily hash → DB + GitHub
  push.ts                        web push sender
  main.ts
apps/backtest/src/
  download.ts, buildBars.ts, dataset.ts, train.ts, calibrate.ts, report.ts, verifyLabels.ts, main.ts
apps/web/                        Next.js app (see Tasks 18–24)
```

---

## Part 1: Core logic (`packages/core`)

### Task 1: Monorepo, config, window math

**Files:**
- Create: `package.json`, `tsconfig.base.json`, `.gitignore`, `.env.example`, `docker-compose.yml`, `packages/core/package.json`, `packages/core/tsconfig.json`, `packages/core/src/config.ts`, `packages/core/src/types.ts`, `packages/core/src/window.ts`
- Test: `packages/core/test/window.test.ts`

**Interfaces:**
- Produces:
  - `type MarketKind = '5m' | '15m'`
  - `interface MarketWindow { kind: MarketKind; start: number; end: number; slug: string }` (unix seconds)
  - `windowFor(kind: MarketKind, tsSec: number): MarketWindow`
  - `windowLenSec(kind: MarketKind): 300 | 900`
  - `config` (default export object): `minEdge 0.04`, `earliestSec 5`, `cutoffSec {'5m':60,'15m':180}`, `warnBelowP 0.45`, `lockInBid 0.90`, `entryDelaySec 10`, `entryStakeUsd 100`, `staleFeedMs 3000`, `freeDelaySec 900`, `grades` (the §5.4 table), `bigTradeUsd 250000`, `venue 'polymarket-intl'` (the only implemented venue; the setting exists so Polymarket US can be added, §6.4), `scalpRules: ScalpRule[]` (Task 8), `feeModel` (Task 6)

- [ ] **Step 1:** `git init`. Commit the existing `docs/` folder alone first: `git add -- docs && git commit -m "docs: design and plan"`.
- [ ] **Step 2:** Create the root `package.json` with `"workspaces": ["packages/*","apps/*"]` and scripts `test` (`vitest run`), `typecheck` (`tsc -b`). Add `tsconfig.base.json` (strict, ES2022, moduleResolution bundler), `.gitignore` (node_modules, .env, .next, dist, data/), and `docker-compose.yml` (postgres:16, port 5432, db `dexup`). Run `npm i -D typescript vitest @types/node`.
- [ ] **Step 3: Write failing tests** in `window.test.ts`:
  - `windowFor('5m', 1765600000)` → `start 1765599900`, `end 1765600200`, `slug 'btc-updown-5m-1765599900'`
  - boundary: `windowFor('5m', 1765599900).start === 1765599900` (exactly at the open belongs to the new window)
  - `windowFor('15m', 1765600000)` → `start 1765599300`, `end 1765600200`, `slug 'btc-updown-15m-1765599300'`
- [ ] **Step 4:** Run `npx vitest run packages/core/test/window.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 5:** Implement `window.ts`, `types.ts` and `config.ts` with the values above.
- [ ] **Step 6:** Run the tests. Expected: PASS.
- [ ] **Step 7:** Commit with message `core: monorepo scaffold, config, window math`.

### Task 2: Bars, aggregation, TWAP

**Files:**
- Create: `packages/core/src/bars.ts`
- Test: `packages/core/test/bars.test.ts`

**Interfaces:**
- Consumes: `config.bigTradeUsd`
- Produces:
  - `type Venue = 'binance-fut' | 'binance-spot' | 'coinbase' | 'bybit'`
  - `interface Trade { venue: Venue; id: string; tsMs: number; price: number; size: number; side: 'buy' | 'sell' }` (side = taker side)
  - `interface Bar { t: number; o: number; h: number; l: number; c: number; buyVol: number; sellVol: number; trades: number; bigBuyVol: number; bigSellVol: number; venueDelta: Record<Venue, number> }` (t = bar start, unix seconds; volumes in BTC)
  - `class BarAggregator { add(trade: Trade): void; closeUpTo(tsSec: number): Bar[]; }` closes all bars with `t < tsSec`. An empty second produces a flat bar at the previous close with zero volume.
  - `resample(bars: Bar[], sec: 15 | 60): Bar[]`
  - `twap60(bars1s: Bar[], atSec: number): number | null` = mean of `c` over bars with `t ∈ [atSec−60, atSec)`; null if fewer than 30 bars.

- [ ] **Step 1: Write failing tests:**
  - `aggregates buy/sell volume by taker side`: two buys (0.5, 0.25) and one sell (0.1) in the same second → `buyVol 0.75`, `sellVol 0.1`, `trades 3`
  - `dedupes by venue+tradeId`: the same trade added twice counts once
  - `fills empty seconds`: trades at s=0 and s=3 → 4 bars, bars 1–2 have `o=h=l=c=` the previous close and `buyVol 0`
  - `big trade`: a buy with `price*size ≥ 250000` adds to `bigBuyVol`
  - `resample 60`: 120 one-second bars → 2 bars; `h` = max, `buyVol` = sum
  - `twap60`: closes 1..60 at t=0..59 → `twap60(bars, 60) === 30.5`; with 20 bars → `null`
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. Keep a dedupe set of `venue:id` pruned to the last 120 s.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit with message `core: bar aggregation and twap60`.

### Task 3: Indicator math (`ta/`)

**Files:**
- Create: `packages/core/src/ta/{ema,sma,rsi,macd,atr,adx,stoch,cci,willr,roc,mfi,tsi,ao,bollinger,keltner,donchian,supertrend,psar,ichimoku,linreg,obv,vwap,zscore}.ts`, `packages/core/src/ta/index.ts`
- Test: `packages/core/test/ta.test.ts`

**Interfaces:**
- Produces: pure functions over number arrays or `Bar[]`. Each returns a series aligned to the input, with `NaN` during warm-up. Signatures:
  - `ema(x: number[], n: number)`, `sma(x, n)`, `rsi(x, n)` (Wilder), `macd(x, 12, 26, 9) → {macd, signal, hist}`, `atr(bars, n)` (Wilder), `adx(bars, n) → {adx, pdi, mdi}`
  - `stoch(bars, k, d) → {k, d}`, `stochRsi(x, n, k, d)`, `cci(bars, n)`, `willr(bars, n)`, `roc(x, n)`, `mfi(bars, n)`, `tsi(x, 25, 13)`, `ao(bars)`
  - `bollinger(x, 20, 2) → {mid, upper, lower, pctB, bandwidth}`, `keltner(bars, 20, 2) → {mid, upper, lower}`, `donchian(bars, n) → {upper, lower}`
  - `supertrend(bars, 10, 3) → {line, dir: (1|-1)[]}`, `psar(bars, 0.02, 0.2) → {sar, dir}`, `ichimoku(bars) → {tenkan, kijun}`, `linregSlope(x, n)`, `obv(bars)`, `vwap(bars)` (cumulative from the first bar given), `zscore(x, n)`

- [ ] **Step 1: Write failing tests** with hand-checked values:
  - `sma([1,2,3,4,5],3)` → `[NaN,NaN,2,3,4]`
  - `ema([1,2,3,4,5],3)` (seeded with SMA) → last value `4`
  - `rsi` of a strictly rising 20-value series → last `100`; strictly falling → last `0`
  - `bollinger` of a constant series → `bandwidth 0`, `pctB` NaN-safe (returns `0.5`)
  - `atr` of bars with constant range 2 and no gaps → last `2`
  - `obv` with closes up, up, down and volumes 1, 2, 3 → `[0, 2, -1]` (first bar 0)
  - `donchian` upper = max high of the last n
  - `linregSlope([1,2,3,4,5],5)` → last `1`
  - `supertrend` dir flips to `-1` after a sharp drop below the line (fixture of 30 bars)
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement using the standard textbook definitions (Wilder smoothing for RSI, ATR and ADX).
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit with message `core: technical indicator math`.

### Task 4: Indicator registry (31 votes) and FeatureContext

**Files:**
- Create: `packages/core/src/indicators/context.ts`, `packages/core/src/indicators/registry.ts`
- Test: `packages/core/test/registry.test.ts`

**Interfaces:**
- Consumes: Task 2 `Bar`, Task 3 `ta/*`
- Produces:
  - `type Group = 'flow' | 'trend' | 'momentum' | 'vol'`
  - `interface BookSnapshot { bids: [number, number][]; asks: [number, number][]; tsMs: number }` (exchange book, price/size)
  - `interface DerivSnapshot { oi: number[]; funding: number; liqBuyUsd60s: number; liqSellUsd60s: number }`
  - `interface FeatureContext { nowSec: number; window: MarketWindow; priceToBeat: number; bars1s: Bar[]; bars15s: Bar[]; bars1m: Bar[]; book: BookSnapshot | null; deriv: DerivSnapshot | null }` (bars newest last; 1s ≥ 900, 1m ≥ 300)
  - `buildContext(args: {nowSec, window, priceToBeat, bars1s, book, deriv}): FeatureContext` (derives 15s/1m by `resample`)
  - `interface Indicator { id: string; group: Group; label: string; reasonUp: string; reasonDown: string; vote(ctx: FeatureContext): number }` returns a clamped value in `[-1,1]`; `0` when data is missing
  - `INDICATORS: Indicator[]` with exactly these 31 ids:
    - flow (12): `cvd30s, cvd1m, cvd3m, takerRatio, deltaZ, whaleImb, venueAgree, futSpotDiv, volSpike, obvSlope, vwapDist, bookImb`
    - trend (8): `emaCross, ema50Pos, macdHist, adxDmi, supertrend, ichimoku, psar, linreg`
    - momentum (8): `rsi7, rsi14, stochRsi, stoch, cci, willr, roc, mfi`
    - vol (3): `bbPctB, keltnerPos, donchianBreak`
  - The other spec inputs (liquidation imbalance, OI×price, TSI, AO, ATR regime, funding extreme, distance-to-beat, time-left) enter as **model features** in Task 5, not as votes, so "agreement" counts only the 31 directional votes.
- Vote scaling rule (one line per family; the implementer picks constants and documents them in a comment): normalize each raw signal into `[-1,1]` with `tanh(raw / scale)`, where `scale` is the raw signal's typical magnitude (e.g. a rolling stdev). Oscillators map their neutral line to 0 (RSI: `(rsi−50)/25`, clamped).

- [ ] **Step 1: Write failing tests:**
  - `has 31 indicators with unique ids and the group counts 12/8/8/3`
  - `every vote is within [-1,1] and finite` over 3 fixtures: a strong uptrend with heavy taker buying, a strong downtrend with heavy selling, flat chop
  - `uptrend fixture: ≥ 24 of 31 votes > 0`, `downtrend fixture: ≥ 24 of 31 votes < 0`
  - `flow indicators read taker side`: identical prices but buyVol ≫ sellVol → `cvd1m > 0.5`, `takerRatio > 0.5`
  - `missing book → bookImb === 0`
  - Fixtures live in `packages/core/test/fixtures.ts` as generators: `makeBars({n, drift, buyShare, seed})`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement context and registry. `label`, `reasonUp` and `reasonDown` are plain English, e.g. `reasonUp: "Heavy buying in the last minute"`.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit with message `core: 31-indicator vote registry`.

### Task 5: Model: features, v0 scorer, logistic and calibration

**Files:**
- Create: `packages/core/src/model.ts`
- Test: `packages/core/test/model.test.ts`

**Interfaces:**
- Consumes: `INDICATORS`, `FeatureContext`, `ta/*`
- Produces:
  - `FEATURE_NAMES: string[]` = the 31 vote ids + `g_flow, g_trend, g_momentum, g_vol` (group means) + `liqImb, oiPx, tsi, ao, atrRegime, fundingExt` + `distZ` + `timeLeftFrac` + `distZxTime`
  - `computeVotes(ctx): Record<string, number>`
  - `buildFeatures(ctx, votes): number[]` (order = `FEATURE_NAMES`). `distZ = (last close − priceToBeat) / (atr1m × sqrt(max(timeLeftSec,1)/60))`, clamped to ±6. `timeLeftFrac = (window.end − nowSec) / windowLen`.
  - `interface ModelSpec { version: string; kind: MarketKind; featureNames: string[]; weights: number[]; bias: number; calib: { x: number[]; y: number[] } | null }`
  - `V0_MODEL(kind): ModelSpec`: hand weights used until a trained model exists. Group weights flow `0.40`, trend `0.20`, momentum `0.20`, vol `0.20` on `g_*`; `distZ` weight `1.2`; all other weights 0; bias 0; calib null.
  - `predictUp(spec, features): number`: sigmoid(w·x + b), then isotonic interpolation through `calib` if present. Throws if `spec.featureNames` differs from `FEATURE_NAMES`.
  - `loadModel(kind): ModelSpec` reads `packages/core/src/models/{kind}.json` if present, else `V0_MODEL`.

- [ ] **Step 1: Write failing tests:**
  - `FEATURE_NAMES length 44 (31 votes + 4 groups + 6 extras + 3 distance/time) and buildFeatures returns 44 finite numbers`
  - `distZ positive when price above priceToBeat; timeLeftFrac 1 at open, 0 at end`
  - `V0 on uptrend fixture with price above priceToBeat → predictUp > 0.6`; downtrend fixture below → `< 0.4`
  - `calibration: calib {x:[0,0.5,1], y:[0.1,0.5,0.8]}` maps raw 0.75 → `0.65`
  - `featureNames mismatch throws`
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit with message `core: feature vector, v0 model, calibrated predict`.

### Task 6: Evaluate, grade, worth-it, fills

**Files:**
- Create: `packages/core/src/evaluate.ts`, `packages/core/src/market.ts`
- Test: `packages/core/test/evaluate.test.ts`, `packages/core/test/market.test.ts`

**Interfaces:**
- Consumes: Task 5
- Produces:
  - `type Grade = 'A+' | 'A' | 'B' | 'C' | 'D'`; `type Direction = 'UP' | 'DOWN'`
  - `interface Evaluation { pUp: number; direction: Direction; p: number; agree: number; total: 31; grade: Grade; reasons: string[]; votes: Record<string, number> }`. `agree` = count of votes whose sign matches direction and `|vote| ≥ 0.1`. `reasons` = up to 3 `reasonUp`/`reasonDown` strings of agreeing indicators ranked by `|weight_i × vote_i|` (v0: group weight / group size).
  - `gradeOf(p: number, agreeFrac: number): Grade`. D when `p < 0.52`, else C below B.
  - `evaluate(ctx, spec): Evaluation`
  - `takerFee(price: number): number`: implement from Polymarket's **current** fee docs for crypto Up/Down markets (read docs.polymarket.com fees page at implementation time). `config.feeModel` switches between `'none'` and `'polymarket-crypto'`. Default to the documented formula; record the doc URL in a code comment.
  - `worthIt(p: number, ask: number, fee = takerFee): { edge: number; maxPrice: number; pass: boolean }` using `config.minEdge`
  - `type Level = [price: number, size: number]`
  - `avgFill(asks: Level[], usd: number): { avgPrice: number; shares: number } | null` walks asks ascending; null if depth < usd

- [ ] **Step 1: Write failing tests:**
  - `gradeOf(0.72,0.75)='A+'`, `gradeOf(0.72,0.60)='A'`, `gradeOf(0.66,0.63)='A'`, `gradeOf(0.60,0.56)='B'`, `gradeOf(0.60,0.50)='C'`, `gradeOf(0.51,0.9)='D'`
  - `worthIt(0.70, 0.55, ()=>0)` → `edge 0.15`, `maxPrice 0.66`, `pass true`; `worthIt(0.60, 0.58, ()=>0)` → `pass false`
  - `avgFill([[0.50,100],[0.52,1000]], 100)` → 50 dollars at 0.50 (100 shares) + 50 dollars at 0.52 (96.1538 shares) → `avgPrice ≈ 0.5098`; `avgFill([[0.5,10]],100)` → `null`
  - `evaluate on uptrend fixture → direction 'UP', reasons.length ≤ 3 and all from agreeing indicators`
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit with message `core: evaluation, grading, worth-it filter, fills`.

### Task 7: Per-window callout state machine

**Files:**
- Create: `packages/core/src/state.ts`
- Test: `packages/core/test/state.test.ts`

**Interfaces:**
- Consumes: `Evaluation`, `worthIt`, `config`, `MarketWindow`
- Produces:
  - `interface TickInput { nowSec: number; feedsHealthy: boolean; priceToBeat: number | null; eval: Evaluation | null; askUp: number | null; askDown: number | null; bidCalled: number | null }`
  - `type WindowPhase = 'WAITING' | 'SCANNING' | 'CALLED' | 'CLOSED'`
  - `interface WindowState { window: MarketWindow; phase: WindowPhase; call: PublishedCall | null; warned: boolean; lockedIn: boolean; lastHiddenSec: number | null }`
  - `interface PublishedCall { id: string; window: MarketWindow; publishedSec: number; direction: Direction; grade: Grade; p: number; agree: number; reasons: string[]; askAtPublish: number; maxPrice: number; edge: number; priceToBeat: number; modelVersion: string; votes: Record<string, number> }` (`id` = `${slug}`; one call per window)
  - `type EngineEvent = {type:'CALLOUT'; call: PublishedCall} | {type:'HIDDEN'; window: MarketWindow; eval: Evaluation; reason: 'grade'|'edge'} | {type:'WARNING'; callId: string; p: number} | {type:'LOCK_IN'; callId: string; bid: number} | {type:'NO_CALL'; window: MarketWindow} | {type:'CLOSED'; window: MarketWindow}`
  - `initWindow(window): WindowState`
  - `stepWindow(s: WindowState, inp: TickInput, modelVersion: string): { state: WindowState; events: EngineEvent[] }`
- Rules (exactly):
  - WAITING → SCANNING once `nowSec ≥ start + earliestSec` and `priceToBeat` is non-null.
  - In SCANNING, publish when all hold: `feedsHealthy`; `nowSec ≤ end − cutoffSec[kind]`; eval grade ∈ {A+, A, B}; the called side's ask is non-null; `worthIt(p, ask).pass`. Then go to CALLED and emit `CALLOUT`.
  - If grade passes but the edge fails, or grade is C/D: emit `HIDDEN` at most once per 30 s per window (for the admin log).
  - At `nowSec > end − cutoffSec` while still SCANNING, emit `NO_CALL` once.
  - In CALLED: if P(called side) from `eval` `< warnBelowP` and not warned → `WARNING` once. If `bidCalled ≥ lockInBid` and not lockedIn → `LOCK_IN` once. A call is never changed.
  - At `nowSec ≥ end` → CLOSED, emit `CLOSED`.

- [ ] **Step 1: Write failing tests:**
  - `waits 5s after open`: at start+4 with a perfect eval → no events
  - `publishes first qualifying tick and only once`: A eval with askUp 0.50 at start+6 → one CALLOUT; the same input at start+7 → no new CALLOUT
  - `no ask means no call` (Review Focus 2): A eval, `askUp null` → no CALLOUT, phase SCANNING
  - `stale feeds block call`: `feedsHealthy false` → no CALLOUT
  - `respects cutoff`: 5m, A eval at `end−59` → no CALLOUT; NO_CALL emitted once
  - `edge too thin → HIDDEN(reason 'edge')`, rate-limited to 1 per 30 s
  - `warning once` when p drops to 0.44 after the call; `lock-in once` at bid 0.91
  - `never flips`: after an UP call, a strong DOWN eval → no CALLOUT, direction unchanged
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement as pure functions (no clocks, no I/O).
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit with message `core: callout state machine`.

### Task 8: Scalp shadow simulator and hash chain

**Files:**
- Create: `packages/core/src/scalp.ts`, `packages/core/src/hashchain.ts`
- Test: `packages/core/test/scalp.test.ts`, `packages/core/test/hashchain.test.ts`

**Interfaces:**
- Produces:
  - `interface ScalpRule { id: string; kind: MarketKind; tp: number; sl: number; maxHoldSec: number }`. `config.scalpRules` defaults: `{id:'5m-a',kind:'5m',tp:0.15,sl:0.12,maxHoldSec:90}`, `{id:'5m-b',kind:'5m',tp:0.25,sl:0.15,maxHoldSec:180}`, `{id:'15m-a',kind:'15m',tp:0.15,sl:0.12,maxHoldSec:300}`, `{id:'15m-b',kind:'15m',tp:0.25,sl:0.15,maxHoldSec:600}`
  - `interface ScalpPos { rule: ScalpRule; callId: string; entry: number; entrySec: number; exit: number | null; exitSec: number | null; reason: 'tp'|'sl'|'time'|'settle'|null }`
  - `stepScalp(pos, bid: number | null, nowSec: number, windowEnd: number, settledWin: boolean | null): ScalpPos`. Exit on `bid ≥ entry+tp` (tp), `bid ≤ entry−sl` (sl), `nowSec−entrySec ≥ maxHoldSec` (time, at bid), or at window end (settle: 1 or 0).
  - `scalpPnl(pos, stakeUsd = 100, fee = takerFee): number`: shares = `stake/entry`; pnl = `shares × exit − stake − fee(entry)×shares − fee(exit)×shares` (no exit fee on settle)
  - `dayHash(prevHash: string, rows: object[]): string` = sha256 hex of `prevHash + '\n' + canonicalJSON(rows sorted by id)` (stable key order)

- [ ] **Step 1: Write failing tests:**
  - `tp exit`: entry 0.50, bids 0.55, 0.66 → exit 0.66, reason 'tp'
  - `sl exit`: bids 0.45, 0.37 → reason 'sl'
  - `time exit` at maxHold with bid 0.52
  - `settle`: never hits a rule, window ends, settledWin true → exit 1, reason 'settle'
  - `scalpPnl` with fee 0: entry 0.5, exit 0.66 → `+32.00`
  - `dayHash` is deterministic and changes if one field changes, if a row is removed, or if prevHash changes; key order in input doesn't matter
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement (`node:crypto` for sha256).
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit with message `core: scalp shadow and hash chain`.

---

## Part 2: Engine (`apps/engine`)

### Task 9: Database schema and repository

**Files:**
- Create: `apps/engine/package.json`, `apps/engine/drizzle.config.ts`, `apps/engine/src/db/schema.ts`, `apps/engine/src/db/client.ts`, `apps/engine/src/db/repo.ts`
- Test: `apps/engine/test/repo.test.ts` (runs against docker-compose Postgres; skipped when `DATABASE_URL` is unset)

**Interfaces:**
- Produces tables (Drizzle):
  - `callouts(id pk text, kind, slug, window_start, window_end, published_at, direction, grade, p, agree, reasons jsonb, ask_at_publish, max_price, edge, price_to_beat, model_version, votes jsonb, entry_fill numeric null, entry_fill_at null, outcome text null ('WIN'|'LOSS'|'VOID'|null=pending), resolved_at null, pnl_usd numeric null, public bool)`. `public` = `PUBLIC_MODE` at publish time.
  - `callout_events(id serial, callout_id, type ('WARNING'|'LOCK_IN'), at, value)`
  - `hidden_signals(id serial, kind, slug, at, direction, grade, p, agree, edge, reason)`
  - `scalp_results(callout_id, rule_id, entry, exit, reason, pnl_usd, pk(callout_id, rule_id))`
  - `bars_1s(t, o,h,l,c, buy_vol, sell_vol)` (rows older than 7 days pruned hourly), `bars_1m(...)` (kept)
  - `daily_hashes(day pk date, prev_hash, hash, count, github_url null)`
  - `profiles(user_id pk uuid, plan ('free'|'pro'), plan_until timestamptz null, stripe_customer_id null)`, `push_subscriptions(id serial, user_id, endpoint unique, keys jsonb, a_plus_only bool)`
  - `engine_state(key pk, value jsonb)` for the kill switch and feed health snapshot
- Repo functions: `insertCallout(call: PublishedCall, isPublic: boolean)`, `setEntryFill(id, price, at)`, `resolveCallout(id, outcome, pnlUsd)` (only when `outcome IS NULL`), `insertEvent`, `insertHidden`, `insertScalp`, `pendingCallouts(olderThanSec)`, `upsertBars1s(bars)`, `insertBar1m(bar)`, `calloutsForDay(day)`, `insertDailyHash`, `lastDailyHash()`, `getKillSwitch(): Promise<boolean>`, `planFor(userId): Promise<'free'|'pro'>`
- **Append-only guard:** a migration adds a Postgres trigger that rejects UPDATE on `callouts` unless the change only sets `entry_fill`, `entry_fill_at` (from null), or `outcome`, `resolved_at`, `pnl_usd` (from null), and rejects all DELETEs.

- [ ] **Step 1: Write failing tests:** `insert then read callout`; `resolveCallout twice keeps first outcome`; `UPDATE of direction is rejected by trigger`; `DELETE is rejected`; `planFor defaults to free`.
- [ ] **Step 2:** Run `docker compose up -d`, then `npx vitest run apps/engine/test/repo.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement the schema, the migration (`drizzle-kit generate` plus a hand-written trigger SQL file) and the repo.
- [ ] **Step 4:** Run `npx drizzle-kit migrate` and the tests. Expected: PASS.
- [ ] **Step 5:** Commit with message `engine: schema, append-only guard, repo`.

### Task 10: Exchange feeds, hub and health

**Files:**
- Create: `apps/engine/src/feeds/{binance,coinbase,bybit,deriv,health,hub}.ts`, `apps/engine/test/fixtures/*.json` (one recorded raw message per stream)
- Test: `apps/engine/test/feeds.test.ts`, `apps/engine/test/health.test.ts`

**Interfaces:**
- Consumes: `Trade`, `BarAggregator`, `BookSnapshot`, `DerivSnapshot`
- Produces:
  - Pure parsers: `parseBinanceAggTrade(msg, venue: 'binance-fut'|'binance-spot'): Trade` (`m === true` → taker **sell**), `parseCoinbaseMatch(msg): Trade[]` (Advanced Trade `market_trades`: `side` is the **maker** side, so invert for taker), `parseBybitTrade(msg): Trade[]` (`S` is taker side), `parseBinanceDepth(msg): BookSnapshot`, `parseForceOrder(msg)`, `parseOpenInterest(json)`, `parseFunding(json)`
  - `class FeedHub extends EventEmitter` starts reconnecting WebSockets (exponential backoff 1 → 30 s, resubscribe on open) for: `wss://fstream.binance.com/stream?streams=btcusdt@aggTrade/btcusdt@depth20@100ms/btcusdt@forceOrder`, `wss://stream.binance.com:9443/ws/btcusdt@aggTrade`, Coinbase `wss://advanced-trade-ws.coinbase.com` channel `market_trades` BTC-USD, Bybit `wss://stream.bybit.com/v5/public/linear` `publicTrade.BTCUSDT`. It polls OI/funding REST every 10 s. Emits `trade`, `book`, `deriv`.
  - `class Health { mark(venue, tsMs); healthy(nowMs): boolean; snapshot(nowMs): Record<Venue, number /*ms since last*/> }`. Primary venues = `binance-fut` and `coinbase`. Healthy = both seen within `staleFeedMs`.
  - Verify each endpoint and message format against the exchange's current docs during implementation, and save one real message per stream as a fixture.

- [ ] **Step 1: Write failing tests:**
  - Each parser on its fixture yields the correct price, size and taker side (a Binance `m:true` fixture → `side 'sell'`; a Coinbase maker `SELL` → taker `'buy'`)
  - `health: stale then recovered`: mark at 0; `healthy(2999)` true, `healthy(3001)` false; mark at 3500 → `healthy(3600)` true
  - `health requires both primaries`: only binance-fut fresh → false
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement parsers, then the hub (thin I/O around the parsers; not unit-tested beyond parsers), then health.
- [ ] **Step 4:** Run. Expected: PASS. Then run the manual smoke `npx tsx apps/engine/src/feeds/hub.ts --smoke`, which prints trades/s per venue for 20 s. Expected: all 4 venues > 0. (From a US IP Binance returns 451; run the smoke on the EU server or a VPN.)
- [ ] **Step 5:** Commit with message `engine: exchange feeds, hub, health`.

### Task 11: Polymarket clients

**Files:**
- Create: `apps/engine/src/polymarket/{gamma,clob,rtds}.ts`, fixtures
- Test: `apps/engine/test/polymarket.test.ts`

**Interfaces:**
- Produces:
  - `findMarket(window: MarketWindow): Promise<{ slug: string; upTokenId: string; downTokenId: string } | null>`: Gamma `GET https://gamma-api.polymarket.com/markets?slug={slug}`. Map outcomes "Up"/"Down" to token ids (parse `clobTokenIds` / `outcomes` JSON strings). Retry every 2 s until found or the window ends. Cache by slug.
  - `marketOutcome(slug): Promise<'UP' | 'DOWN' | 'VOID' | null>`: null while unresolved. `outcomePrices` `["1","0"]` aligned to `outcomes` gives the winner; `["0.5","0.5"]` gives `VOID`.
  - `class ClobBooks` subscribes to `wss://ws-subscriptions-clob.polymarket.com/ws/market` with `{"assets_ids":[...],"type":"market"}`, sends text `PING` every 10 s, and keeps the latest book per token from `book` and `price_change` events. API: `track(tokenIds: string[])`, `bestAsk(tokenId): number | null`, `bestBid(tokenId): number | null`, `asks(tokenId): Level[]`. Falls back to REST `GET https://clob.polymarket.com/book?token_id=` when there has been no WS book for 5 s.
  - `class ChainlinkTwap` connects to RTDS `wss://ws-live-data.polymarket.com`, topic `crypto_prices_twap_sixty`, filter `{"symbol":"btc/usd"}`, text `PING` every 5 s. API: `valueAt(tsSec): number | null`. If RTDS is gone or failing, `available = false` and the runner uses `twap60` from exchange bars, labelled "est." (§3). Check the current docs; if PolyBolt has replaced RTDS, implement PolyBolt `price.crypto.twap` with `{"symbol":"btcusd","window_seconds":60,"provider":"chainlink"}` behind the same API.
- Treat every Polymarket field as untrusted input: validate with zod and return null on shape mismatch.

- [ ] **Step 1: Write failing tests** (fixtures, no network): `findMarket maps Up/Down token ids`; `marketOutcome '["1","0"]' with outcomes '["Up","Down"]' → 'UP'`; `'["0.5","0.5"]' → 'VOID'`; `unresolved → null`; `ClobBooks applies book then price_change → bestAsk updated`; `malformed payload → null, no throw`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS. Manual smoke: `npx tsx apps/engine/src/polymarket/gamma.ts --smoke` prints the current 5m and 15m slugs, their token ids and live best asks.
- [ ] **Step 5:** Commit with message `engine: polymarket gamma, clob, chainlink twap`.

### Task 12: Runner (the 1 Hz engine loop)

**Files:**
- Create: `apps/engine/src/runner.ts`, `apps/engine/src/main.ts`, `apps/engine/src/bus.ts`
- Test: `apps/engine/test/runner.test.ts`

**Interfaces:**
- Consumes: FeedHub, Health, BarAggregator, buildContext, loadModel, evaluate, stepWindow, findMarket, ClobBooks, ChainlinkTwap, repo
- Produces:
  - `class Bus extends EventEmitter` emits typed `LiveMessage`: `{t:'bar', kind:'1s', bar}` | `{t:'window', window, priceToBeat, priceToBeatEst: boolean}` | `{t:'scan', kind, agree, total, direction, grade}` (no p, no edge) | `{t:'callout', call}` | `{t:'event', callId, type, value}` | `{t:'result', callId, outcome}` | `{t:'health', healthy}`. Exported as a type for web.
  - `class Runner { constructor(deps: RunnerDeps); tick(nowSec: number): Promise<void> }`. `RunnerDeps` injects clock-free dependencies so tests can feed scripted data.
- Per tick, for each kind (`5m`, `15m`):
  1. Close 1s bars up to `nowSec`; persist; emit `bar`.
  2. If the window rolled over: `initWindow`, `findMarket`, `books.track`; set `priceToBeat = chainlink.valueAt(start) ?? twap60(bars, start)`; emit `window`.
  3. Build the context, `evaluate`, and call `stepWindow` with asks/bids from ClobBooks and `feedsHealthy = health.healthy() && !killSwitch`.
  4. Handle events: `CALLOUT` → `insertCallout(call, PUBLIC_MODE)`, emit, schedule the entry fill at `+entryDelaySec` (`avgFill(asks, entryStakeUsd)` → `setEntryFill`), start shadow scalps (Task 14), push (Task 15). `HIDDEN` → `insertHidden`. `WARNING`/`LOCK_IN` → `insertEvent`, emit, push.
  5. Emit `scan` once per tick.
- `main.ts`: load env, start hub/books/twap, run `tick(Math.floor(Date.now()/1000))` aligned to each second boundary, start gateway, resolver and hash publisher, and handle SIGTERM gracefully.

- [ ] **Step 1: Write failing tests** with fake deps (scripted trades → strong uptrend; a fake book with ask 0.50; `findMarket` stub):
  - `publishes one callout in a strong window and persists it`, with `public` equal to the injected `PUBLIC_MODE`
  - `entry fill recorded 10s after publish`
  - `kill switch on → no callout`
  - `window rollover emits window message with priceToBeat; est=true when chainlink unavailable`
  - `scan messages never include p or edge`
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit with message `engine: runner loop`.

### Task 13: Live gateway

**Files:**
- Create: `apps/engine/src/gateway.ts`
- Test: `apps/engine/test/gateway.test.ts`

**Interfaces:**
- Consumes: Bus, repo (`planFor`), Supabase JWT secret (`SUPABASE_JWT_SECRET`)
- Produces: a WebSocket server on `GATEWAY_PORT` (path `/live`). The client sends `{"op":"auth","token":"<supabase access token>"}` within 5 s, or the socket is closed. Server → client: the `LiveMessage` types from Task 12, plus `{t:'snapshot', ...}` and `{t:'plan', plan}`.
  - **Pro** sockets: everything, live.
  - **Free / unauthenticated** sockets: `bar`, `window`, `health`, and `callout`/`result` only for calls with `published_at ≤ now − freeDelaySec`. No `scan`, no live events.
  - **Admin** (user id in `ADMIN_USER_IDS`): everything, including non-public (paper-mode) callouts.
  - Non-admin sockets never receive callouts with `public=false`.
  - `snapshot` on auth: the current windows (both kinds) and price to beat, the active call per kind (if allowed), the last 900 1s bars and the last 300 1m bars (so both the 15s and 1m chart views have history), and the last 20 results (allowed ones).
  - Re-check every socket's plan every 60 s. On a change, send `{t:'plan'}` and a fresh snapshot.

- [ ] **Step 1: Write failing tests** (in-process server and `ws` client, stubbed `planFor` and JWT):
  - `snapshot on connect` (Review Focus 4)
  - `pro gets live callout`; `free does not get live callout but gets it after 900s`
  - `paper-mode callout reaches admin only`
  - `downgrade on lapse` (Review Focus 5): plan flips pro→free; within the next recheck the socket gets `{t:'plan',plan:'free'}` and stops receiving live callouts
  - `no auth within 5s → closed`
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement (verify JWTs with `jose`).
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit with message `engine: live gateway with plan gating`.

### Task 14: Outcome resolver, scalp runner, daily hash publisher

**Files:**
- Create: `apps/engine/src/resolver.ts`, `apps/engine/src/scalpRunner.ts`, `apps/engine/src/hashPublisher.ts`
- Test: `apps/engine/test/resolver.test.ts`, `apps/engine/test/scalpRunner.test.ts`, `apps/engine/test/hashPublisher.test.ts`

**Interfaces:**
- Produces:
  - `startResolver(deps)`: every 15 s, for `pendingCallouts(olderThanSec: 0)` past `window_end`, calls `marketOutcome(slug)`. `UP`/`DOWN` → WIN/LOSS by direction, with `pnl_usd` for $100 at `entry_fill` (fallback `ask_at_publish`) minus the entry fee: win = `shares × 1 − 100 − fee`, loss = `−100 − fee`. `VOID` → outcome `VOID`, pnl 0. Emits `result`. Logs a warning for a call still unresolved after 30 min, and keeps retrying.
  - `ScalpRunner.start(call, entryFill)`: one `ScalpPos` per matching `config.scalpRules`, stepped each tick with `books.bestBid(called token)`. Writes `insertScalp` on exit or at settlement (from the resolver). Never emits on the Bus.
  - `startHashPublisher(deps)`: at 00:05 UTC, `dayHash(lastHash ?? 'GENESIS', calloutsForDay(yesterday, public only, all fields))` → `insertDailyHash` → commits `hashes/YYYY-MM-DD.txt` (content: `hash`, `prev`, `count`) to `HASH_REPO` (owner/name) through the GitHub contents API using `GITHUB_TOKEN`, and stores the returned html_url. Calls with outcome still pending at 00:05 are included as pending (the hash covers the call as published, not its outcome).

- [ ] **Step 1: Write failing tests:**
  - `resolver: UP outcome on UP call → WIN with pnl`, `void market → VOID, excluded` (Review Focus 3), `unresolved stays pending and retries`
  - `scalpRunner: writes one row per matching rule; none for other kind`
  - `hashPublisher: chains prevHash from last day; GitHub client called with path hashes/2026-12-14.txt` (stub client)
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit with message `engine: resolver, shadow scalps, daily hash`.

### Task 15: Web push sender

**Files:**
- Create: `apps/engine/src/push.ts`
- Test: `apps/engine/test/push.test.ts`

**Interfaces:**
- Produces: `sendCalloutPush(call)`, `sendEventPush(callId, type, value)`. Uses the `web-push` lib with `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY`/`VAPID_SUBJECT`. Sends only to Pro users (and admins for paper-mode calls), respects `a_plus_only`, and deletes subscriptions that return 404/410.
- Payload: `{title: "▲ UP · A+ · BTC 5m", body: "Win chance 72% · worth it up to 64¢ · 3:52 left", url: "/app?m=5m"}`. Warning: `"⚠ Momentum turned against your BTC 5m UP call"`. Lock-in: `"⚡ BTC 5m UP is at 91¢. Lock in profit or hold for $1"`.

- [ ] **Step 1: Write failing tests** (stub sender): `pro-only recipients`; `a_plus_only filters a B call`; `410 deletes subscription`; `payload text matches spec format`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit with message `engine: web push`.

---

## Part 3: Backtest and training (`apps/backtest`)

### Task 16: Historical data and bars

**Files:**
- Create: `apps/backtest/package.json`, `apps/backtest/src/download.ts`, `apps/backtest/src/buildBars.ts`
- Test: `apps/backtest/test/buildBars.test.ts`

**Interfaces:**
- Produces:
  - CLI `npm run -w backtest download -- --from 2025-12-01 --to 2026-12-01`: fetches `https://data.binance.vision/data/futures/um/daily/aggTrades/BTCUSDT/BTCUSDT-aggTrades-YYYY-MM-DD.zip` and the spot equivalent into `data/raw/`. Verifies each `.CHECKSUM`. Skips files already present.
  - `buildDayBars(csvPath, venue): Bar[]` streams the CSV through `BarAggregator` (CSV `is_buyer_maker` true → taker sell). Writes `data/bars/YYYY-MM-DD.bin` (Float64 columns).
- [ ] **Step 1: Write failing test:** a 6-row CSV fixture builds the expected bars (taker side mapping, empty-second fill).
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement (stream unzip with `yauzl`, parse with `csv-parse`).
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit with message `backtest: binance history download and bar builder`.

### Task 17: Dataset, training, calibration, reports

**Files:**
- Create: `apps/backtest/src/{dataset,train,calibrate,report,verifyLabels,main}.ts`
- Test: `apps/backtest/test/train.test.ts`, `apps/backtest/test/calibrate.test.ts`

**Interfaces:**
- Consumes: core `buildContext`, `computeVotes`, `buildFeatures`, `FEATURE_NAMES`, `twap60`, `windowFor`
- Produces:
  - `buildDataset(days, kind, sampleEverySec = 5): {X: Float64Array[], y: Uint8Array, meta: {slug, tSec}[]}`. One row per sample second inside `[start+5, end−cutoff]`. Label = `twap60(end) ≥ twap60(start)`. Features use only data `< tSec` (no lookahead: the test asserts this).
  - `trainLogistic(X, y, {l2: number, epochs: number, lr: number}): {weights, bias}` (full-batch gradient descent, features standardized, scale folded back into the weights)
  - `fitIsotonic(pRaw: number[], y: number[]): {x: number[], y: number[]}` (pool-adjacent-violators)
  - `walkForward(kind)`: monthly folds. Train on all prior months, calibrate on the month before the test month, test on the test month. Writes `reports/{kind}-{date}.md` with win rate and count per grade, the calibration table (deciles) and a reliability plot as ASCII.
  - `verifyLabels(kind, days)`: compares our `twap60` labels with real Polymarket outcomes from Gamma for past slugs, and prints the agreement %.
  - `edgeSim(kind, days)`: for past windows where `GET https://clob.polymarket.com/prices-history?market={tokenId}&fidelity=1` returns data, replays the state machine (Task 7) with historical asks (approximated by price-history + 0.01). It reports calls, win rate and ROI per grade in the walk-forward report. Windows without price history are skipped and counted (§7).
  - The final fit on all data writes `packages/core/src/models/{kind}.json` (`ModelSpec` with `version = '{kind}-YYYYMMDD'`).
  - CLI `npm run -w backtest train -- --kind 5m`.
- [ ] **Step 1: Write failing tests:**
  - `trainLogistic recovers a known separable rule` (synthetic: y = x0 > 0 → weight0 > 0 and accuracy > 0.95)
  - `fitIsotonic output is monotonic non-decreasing`
  - `dataset has no lookahead`: mutating bars at `t ≥ tSec` doesn't change that row's features
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS. Then run `download` for 30 days and `train --kind 5m`. Expected: a report file exists and the model JSON loads through `loadModel('5m')` without a featureNames error.
- [ ] **Step 5:** Commit the code and the first model JSONs with message `backtest: dataset, training, calibration, reports`.

---

## Part 4: Website (`apps/web`)

### Task 18: Next.js app, theme, UI primitives

**Files:**
- Create: `apps/web/` via `npx create-next-app@latest apps/web --ts --tailwind --app --eslint --src-dir --no-import-alias`, then `apps/web/src/app/globals.css` (theme tokens from Global Constraints as CSS variables + Tailwind `@theme`), `apps/web/src/components/ui/{Button,Card,Badge,GradeBadge,Countdown,Stat,Disclaimer}.tsx`, `apps/web/src/app/layout.tsx` (Inter for text, `font-variant-numeric: tabular-nums` utility, top nav with logo, Results, Pricing, Log in/App)
- Test: `apps/web/test/ui.test.tsx` (Vitest + Testing Library)

**Interfaces:**
- Produces: `<GradeBadge grade="A+"|"A"|"B" />` (A+ glowing violet, A solid violet, B outlined violet); `<Countdown toSec={number} />` (mm:ss, turns rose in the last 60 s); `<Disclaimer />` (the exact Global Constraints sentence); `<DirectionPill dir="UP"|"DOWN" />` (▲ violet / ▼ rose, with text, not color alone).
- [ ] **Step 1: Write failing tests:** `GradeBadge renders text A+`; `Countdown formats 125 as 02:05`; `Disclaimer contains exact text`; `DirectionPill DOWN has text 'DOWN' and the rose class`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS. Run `npm run -w web dev` and check that the layout renders dark with the purple accents.
- [ ] **Step 5:** Commit with message `web: app scaffold, theme, primitives`.

### Task 19: Auth, plans, payments

**Files:**
- Create: `apps/web/src/lib/supabase/{server,client}.ts`, `apps/web/src/lib/payments/{provider.ts,stripe.ts}`, `apps/web/src/app/api/stripe/webhook/route.ts`, `apps/web/src/app/api/checkout/route.ts`, `apps/web/src/app/api/portal/route.ts`, `apps/web/src/app/login/page.tsx`, `apps/web/src/app/account/page.tsx`, `apps/web/src/middleware.ts`
- Test: `apps/web/test/payments.test.ts`

**Interfaces:**
- Consumes: the `profiles` table (shared Postgres; web uses Drizzle schema imported from `apps/engine/src/db/schema.ts`, re-exported through a small `packages/db` alias or a relative import; implementer's choice, one source of truth)
- Produces:
  - `interface PaymentProvider { checkoutUrl(userId: string, priceKey: 'pro_monthly'|'pro_yearly'): Promise<string>; portalUrl(userId: string): Promise<string>; handleWebhook(rawBody: string, signature: string): Promise<{userId: string, plan: 'free'|'pro', until: Date | null} | null> }`
  - `stripeProvider` implements it. Webhook events: `checkout.session.completed`, `customer.subscription.updated|deleted` → upsert `profiles.plan/plan_until`. Price ids come from env `STRIPE_PRICE_PRO_MONTHLY`, `STRIPE_PRICE_PRO_YEARLY`.
  - `getSessionPlan(): Promise<{userId: string|null, plan: 'free'|'pro', isAdmin: boolean}>` (server)
  - Login: Supabase email magic link + Google. `/app`, `/account` and `/admin` require login (middleware). `/admin` also requires `isAdmin`.
- [ ] **Step 1: Write failing tests:** `subscription.deleted webhook → plan free`; `checkout.session.completed → plan pro with until`; `bad signature → 400`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS. Manual: `stripe listen --forward-to localhost:3000/api/stripe/webhook`, buy with test card 4242…, and `/account` shows Pro.
- [ ] **Step 5:** Commit with message `web: auth, plans, payment provider`.

### Task 20: Live chart

**Files:**
- Create: `apps/web/src/lib/live.ts`, `apps/web/src/components/chart/LiveChart.tsx`
- Test: `apps/web/test/live.test.ts`

**Interfaces:**
- Consumes: `LiveMessage` type from the engine (Task 12), gateway URL `NEXT_PUBLIC_GATEWAY_URL`
- Produces:
  - `useLive(kind: MarketKind)` React hook: connects, sends `auth` with the Supabase access token, reconnects with backoff, applies `snapshot` and then deltas into a store `{plan, window, priceToBeat, priceToBeatEst, bars1m: Bar[], bars15s: Bar[], activeCall, events, results, scan, healthy}` (1s bars resampled client-side to 15s and 1m with core `resample`). `reduceLive(state, msg)` is exported pure for testing.
  - `<LiveChart kind bars interval="1m"|"15s" window priceToBeat calls />`: lightweight-charts v5 with a candlestick series, a histogram pane showing buy volume (violet) up and sell volume (muted) down, a price line at the price to beat ("price to beat" or "price to beat (est.)"), vertical markers for window start/end, and series markers ▲/▼ with the grade letter at each call's publish time. After settlement the marker text gets ✅/❌.
- [ ] **Step 1: Write failing tests** for `reduceLive`: `snapshot replaces state`; `bar appends and updates the last 1m candle`; `callout sets activeCall for matching kind`; `window message clears activeCall from previous window`; `result marks the matching call`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit with message `web: live data hook and chart`.

### Task 21: Dashboard (`/app`): callout panel, scanning, alerts

**Files:**
- Create: `apps/web/src/app/app/page.tsx`, `apps/web/src/components/dash/{MarketTabs,CalloutPanel,ScanningPanel,AgreementMeter,RecentResults,TodayStats,IndicatorDrawer,AlertSettings}.tsx`, `apps/web/public/sw.js`, `apps/web/src/app/api/push/subscribe/route.ts`, `apps/web/public/sounds/callout.mp3`
- Test: `apps/web/test/dash.test.tsx`, `apps/web/e2e/dashboard.spec.ts` (Playwright, with a fake gateway)

**Interfaces:**
- Consumes: `useLive`, `LiveChart`, UI primitives, `getSessionPlan`
- Produces the §6.1 layout: tabs `[BTC 5m] [BTC 15m]` (URL `?m=5m|15m`) and a countdown to window close with a ● live / ● data paused dot. Chart on the left (≈70%), panel on the right (≈30%). Stacked on mobile: panel on top, chart below.
  - `CalloutPanel` (active call): DirectionPill, GradeBadge, "win chance {p}%", "worth it up to {maxPrice}¢", "Polymarket now: {ask}¢ ✓/✗" (✓ when ask ≤ maxPrice, live from the bus via the `scan`/book field the gateway sends to Pro; if not available, hide the row), AgreementMeter "{agree} / 31 indicators", three reasons, a ⚠ warning banner or ⚡ lock-in banner when those events exist, and an "Open on Polymarket" link `https://polymarket.com/event/{slug}`.
  - `ScanningPanel` (no call): "Scanning… no call worth taking yet" with a live agreement meter from `scan`. For free users: "Live calls are for Pro. Free shows calls 15 minutes late" with an upgrade button.
  - `TodayStats` "A+ 9/11 · A 14/20 · B 6/10" (today, public calls, wins/settled, excluding VOID). `RecentResults` shows the last 10 ✅/❌.
  - `IndicatorDrawer` (Pro): all 31 votes grouped, with bars from −1 to +1.
  - `AlertSettings`: sound on/off, "push notifications" toggle (registers `sw.js`, subscribes with `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, POSTs to `/api/push/subscribe`) and an "A+ only" toggle.
  - The footer shows `<Disclaimer />`.
- Gateway addition (fold into this task): for Pro, `scan` also carries `{askUp, askDown}` so the panel can show the live price check. The gateway test from Task 13 gains `pro scan includes asks; free scan absent`.
- [ ] **Step 1: Write failing tests:** `CalloutPanel shows 'worth it up to 64¢' and ✓ when ask 55`; `shows ✗ when ask 70`; `free user sees upgrade message, not a live call`; `warning banner appears on WARNING event`; Playwright `dashboard renders tabs, chart canvas, and panel with fake gateway callout`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npx vitest run apps/web` and `npx playwright test`. Expected: PASS. Manual: open `/app` at 375px width; the panel is above the chart and nothing overflows.
- [ ] **Step 5:** Commit with message `web: dashboard, callout panel, alerts`.

### Task 22: Track record (`/results`)

**Files:**
- Create: `apps/web/src/app/results/page.tsx`, `apps/web/src/app/api/results/route.ts`, `apps/web/src/app/api/results/csv/route.ts`, `apps/web/src/lib/stats.ts`
- Test: `apps/web/test/stats.test.ts`

**Interfaces:**
- Produces:
  - `summarize(rows): {byGrade: Record<'A+'|'A'|'B', {n, wins, winRate, roiPct}>, byKind, byModel}` over **public, settled, non-VOID** callouts with `published_at ≤ now − freeDelaySec`. ROI uses `pnl_usd` ($100 stakes).
  - The page shows stat cards per grade, filters (market, grade, model version, date range), a paginated table (time, market, direction, grade, p, worth-it price, entry fill, outcome, P&L), a "Download CSV" button, and a "Daily fingerprints" list linking each `daily_hashes.github_url`. Each row links to `/results/{id}` (a single-call page, also the share-card target).
  - The API never returns scalp data or non-public calls.
- [ ] **Step 1: Write failing tests:** `summarize excludes VOID and pending`; `winRate 2/3 = 66.7`; `roi computed from pnl`; `non-public rows excluded`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit with message `web: public track record`.

### Task 23: Landing, pricing, legal, share cards

**Files:**
- Create: `apps/web/src/app/page.tsx`, `apps/web/src/app/pricing/page.tsx`, `apps/web/src/app/{terms,privacy,disclaimer}/page.tsx`, `apps/web/src/app/results/[id]/page.tsx`, `apps/web/src/app/api/card/[id]/route.tsx`
- Test: `apps/web/test/card.test.ts`, `apps/web/e2e/landing.spec.ts`

**Interfaces:**
- Landing sections: hero ("BTC Up/Down callouts for Polymarket, graded A+ to B") with the live chart in free mode (delayed calls), headline stats from `summarize` (with a "see every call" link to `/results`), "How it works" in 3 steps (bot reads buying/selling across exchanges → grades the call → only posts when it's worth the price), sample callout card, pricing teaser, FAQ (what UP/DOWN means, the price to beat, why calls are sometimes skipped, what the grades mean, no switching), and `<Disclaimer />`.
- Pricing: Free vs Pro (monthly/yearly) with a checkout button (`/api/checkout`). Prices are read from Stripe at build time; no prices are hard-coded.
- Legal pages: plain-language drafts that cover §10 points. Mark them "draft. Have a lawyer review before charging" in an HTML comment.
- `GET /api/card/{id}` → a 1200×675 PNG via `next/og`: black/purple background, "BTC 5m · ▲ UP · A+", "Entry 55¢ → WIN ✅", the timestamp, `dexup` link, and the disclaimer line. Returns 404 for pending, non-public or unknown ids. `/results/{id}` sets `og:image` to it so links unfurl on X.
- [ ] **Step 1: Write failing tests:** `card 404 for pending call`; `card 404 for non-public`; `card 200 image/png for settled public call`; Playwright `landing shows disclaimer and stats link`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit with message `web: landing, pricing, legal, share cards`.

### Task 24: Admin (`/admin`)

**Files:**
- Create: `apps/web/src/app/admin/page.tsx`, `apps/web/src/app/api/admin/{killswitch,gate,scalps,hidden}/route.ts`, `apps/web/src/lib/gate.ts`
- Test: `apps/web/test/gate.test.ts`

**Interfaces:**
- Produces:
  - `gateStatus(rows): Record<'A+'|'A'|'B', {n, winRate, wilsonLow, wilsonHigh, bandLow, bandHigh, roiPct, pass}>`. Pass = `n ≥ 100` AND the 90% Wilson interval overlaps `[bandLow, bandHigh]` (A+ `[0.70,1]`, A `[0.64,0.70]`, B `[0.58,0.64]`) AND `roiPct > 0` (§7). Computed over **all** calls, including paper mode.
  - Page sections: feed health (ms since the last message per venue, from `engine_state`), model version per kind, kill-switch toggle (writes `engine_state.killSwitch`), launch-gate table and the `PUBLIC_MODE` status, live calibration (decile table of p vs actual), **hold vs scalp** table (per grade × kind: hold P&L vs each scalp rule's P&L, from `scalp_results`), and the last 100 hidden signals.
- [ ] **Step 1: Write failing tests:** `wilson 90% for 70/100 ≈ [0.62, 0.77]`; `gate fails under 100 calls`; `gate passes for A with 110 calls at 0.66 and positive roi`; `admin API returns 403 for non-admin`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit with message `web: admin, launch gate, hold vs scalp`.

---

## Part 5: Ship

### Task 25: Deploy and end-to-end smoke

**Files:**
- Create: `apps/engine/Dockerfile`, `deploy/engine.compose.yml`, `deploy/README.md`, `.env.example` (complete), `scripts/smoke.ts`
- Test: `scripts/smoke.ts` (run manually against a deployment)

**Interfaces:**
- `.env.example` lists every variable used in Tasks 1–24, each with a one-line comment: `DATABASE_URL, PUBLIC_MODE, GATEWAY_PORT, SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_JWT_SECRET, ADMIN_USER_IDS, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PRICE_PRO_MONTHLY, STRIPE_PRICE_PRO_YEARLY, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, GITHUB_TOKEN, HASH_REPO, NEXT_PUBLIC_GATEWAY_URL, NEXT_PUBLIC_VAPID_PUBLIC_KEY, NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY`.
- `deploy/README.md`, written for the owner in plain steps: create the Supabase project, run migrations, create the EU VPS (e.g. Hetzner Falkenstein CX22), install Docker, `docker compose -f deploy/engine.compose.yml up -d` (engine plus Caddy for TLS on `live.<domain>`), deploy `apps/web` to Vercel, set env vars, create the Stripe products and webhook, create the public `dexup-hashes` GitHub repo and a fine-grained token, generate VAPID keys (`npx web-push generate-vapid-keys`), and keep `PUBLIC_MODE=false` until `/admin` shows the gate passing.
- `scripts/smoke.ts`: connects to the gateway as admin, waits ≤ 15 min, and asserts it received `snapshot`, `bar` (≥ 60), `window` for both kinds, `scan` and `health:true`. Also checks that `/`, `/results` and `/pricing` return 200.
- [ ] **Step 1:** Write the Dockerfile (node:24-slim, `npm ci -w engine`, `tsx src/main.ts`) and the compose file (restart: always, healthcheck on a `/healthz` HTTP endpoint added to `main.ts` that returns 200 only when `health.healthy()`).
- [ ] **Step 2:** Run `docker build -f apps/engine/Dockerfile .`. Expected: success.
- [ ] **Step 3:** Run the whole suite: `npm test` and `npm run typecheck`. Expected: all PASS with 0 type errors.
- [ ] **Step 4:** Deploy to staging following `deploy/README.md`, then run `npx tsx scripts/smoke.ts --gateway wss://live.<domain>/live`. Expected: all assertions pass.
- [ ] **Step 5:** Commit with message `ship: docker, deploy guide, smoke test`.
