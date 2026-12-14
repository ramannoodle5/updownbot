# DexUp — BTC Up/Down Callout Bot: Design

Date: 2026-12-13
Status: final draft for owner approval
Working name: **DexUp** (from the project folder; easy to rename)

## 1. Intent and why

A subscription product that publishes graded **UP / DOWN callouts** for Polymarket's
**BTC Up or Down 5-minute** and **15-minute** markets. The owner wants to sell it and
promote it on X, so three things matter as much as the signal itself:

1. **Calls that are worth taking.** A correct call is only profitable if the price paid on
   Polymarket is below the call's real win rate. Callouts that win but lose money over
   time are a failure.
2. **Trust.** A public, uneditable track record whose win rates match the grades, so
   results posted on X hold up when people check them.
3. **Looks and ease.** A purple-and-black site that looks premium and that a
   non-trader understands in seconds: which way, how strong, how much to pay at most,
   how long is left.

## 2. Goals, non-goals, anti-goals

**Goals**
- Live callouts for BTC 5m and 15m Up/Down markets, graded **A+ / A / B**. Only those
  grades are ever shown to users.
- Direction is decided only from exchange market data: 30+ indicators, with buy/sell
  volume (order flow) weighted most heavily.
- Polymarket's live price is used for exactly one thing, the **worth-it filter**: a call is
  published only if its estimated win probability beats the current Polymarket price by
  a safety margin. It never decides direction.
- A live chart with callouts marked on it, plus a callout panel on the right.
- A public track record, graded on Polymarket's real resolved outcomes.
- Accounts, subscription billing, a free tier, and alerts.
- Share-ready result images for X.

**Non-goals (v1)**
- Auto-trading or placing bets for users. The product only publishes callouts.
- Assets other than BTC, or timeframes other than 5m and 15m. The engine should not
  make adding ETH or SOL hard later, but v1 does not ship them.
- Telegram or Discord bots. These are the first follow-up (section 12).
- Mobile apps. The site must work well on phones.

**Anti-goals (a failure even if it "works")**
- Callouts with a negative expected value at the price shown.
- A track record that can be edited, filtered or cherry-picked, or that shows a different
  win rate from what really settled on Polymarket.
- Grades that are "vibes": each grade must mean a measured win rate.
- Using Polymarket odds or the order book to choose UP vs DOWN.
- Marketing copy that promises profits or quotes unverified win rates.
- Publishing callouts while data feeds are stale or broken.

## 3. Key facts the design rests on (researched 2026-12-13)

- **How these markets settle:** Polymarket's crypto Up/Down markets resolve on
  **Chainlink's BTC/USD 60-second TWAP** (a 60-second average), not spot. The TWAP at
  window start is the "price to beat". The TWAP at window end is the final price.
  The result is **Up if final ≥ price to beat**, else Down.
  Consequence: **the engine must predict TWAP_end ≥ TWAP_start, not candle close vs
  open.** In the last ~60 s of a window, part of the final value is already locked in.
  The engine should know this.
  - *Builder: re-check each market's Rules text when implementing (stream name and
    TWAP window), because sources disagree on 30 s vs 60 s for some markets.*
- **Market discovery:** 5m markets use slugs like `btc-updown-5m-{windowStartEpoch}`.
  15m markets follow the same pattern (`btc-updown-15m-…`; confirm). Gamma API gives the
  outcome token IDs.
- **Polymarket prices (public, no auth):** CLOB REST `https://clob.polymarket.com`
  (`/book`, `/price`, `/midpoint`) and the market WebSocket
  `wss://ws-subscriptions-clob.polymarket.com/ws/market`.
- **Chainlink price feed:** Legacy RTDS `wss://ws-live-data.polymarket.com`, topic
  `crypto_prices_twap_sixty` with `{"symbol":"btc/usd"}`. It is being replaced by PolyBolt
  (`wss://ws-live-v2.polymarket.com/ws`, channel `price.crypto.twap`), which needs CLOB API
  credentials and a Chainlink Data Streams key. Because of that churn, **the design does
  not depend on it**:
  - **Grading** uses each market's official resolved outcome from Gamma after close. This
    is exact and robust.
  - **The live "price to beat" line** uses the RTDS/PolyBolt TWAP when available. Otherwise
    it shows our own 60 s TWAP built from exchange data, labelled "est.".
- **Binance blocks US IP addresses.** The engine server must run in a non-US region
  (e.g. EU) to read Binance data.

## 4. Approaches considered

| | Approach | Trade-offs |
|---|---|---|
| **A (picked)** | **TypeScript everywhere:** Node engine and backtester + Next.js website, sharing one indicator/scoring package | One language and one codebase. The **exact same indicator code runs in backtests and live**, which is the main defense against "great backtest, bad live". Fewer quant libraries, but every indicator here is simple to write and test. |
| B | Python engine (pandas/numpy, TA libs) + Next.js site | Best research tooling. But two languages, two deploys, and backtest and live code tend to drift apart. Harder for one owner to maintain. |
| C | TradingView Pine alerts + webhook + site | Fastest demo. It can't read real taker buy/sell flow across exchanges, can't run the worth-it filter, and can't calibrate grades. Rejected. |

**Picked A.** The owner handed over the how. Matching live behavior to tested behavior is
the property the product's credibility depends on, and A gives it most directly.

## 5. How callouts work (the engine)

### 5.1 Data in (all exchange data; never Polymarket for direction)
- **Trades with taker side** (true aggressive buys vs sells): Binance USD-M futures
  BTCUSDT `aggTrade`, Binance spot BTCUSDT, Coinbase BTC-USD `market_trades`, Bybit
  BTCUSDT. These are aggregated into **1-second bars** carrying price, buy volume, sell
  volume, trade count and large-trade volume.
- **Order book depth** (top levels) from Binance futures and Coinbase, for book imbalance.
- **Derivatives context:** Binance futures open interest, funding and liquidations
  (`forceOrder`).
- **Health:** each feed has a heartbeat. If the main sources are stale for more than 3 s,
  no callouts are published and the UI shows "Data paused".

### 5.2 Indicators (≥ 30, in four groups)
Computed on 1 s / 15 s / 1 m bars as each one needs. Every indicator outputs a **vote**
from −1 (strong down) to +1 (strong up).

- **Order flow and volume (weighted heaviest):** CVD (cumulative volume delta) slope over
  30 s / 1 m / 3 m; taker buy/sell ratio; volume-delta z-score; large-trade
  ("whale") imbalance; cross-exchange CVD agreement; futures-vs-spot CVD divergence;
  volume spike vs a 20-bar average; OBV slope; VWAP distance (session and window);
  order-book imbalance; liquidation imbalance; open-interest change × price direction.
- **Trend:** EMA 9/21 cross and slope; EMA 50 position; MACD histogram; ADX/DMI;
  Supertrend; Ichimoku Tenkan/Kijun; Parabolic SAR; linear-regression slope.
- **Momentum:** RSI 7 and 14; Stoch RSI; Stochastic; CCI; Williams %R; ROC; MFI; TSI;
  Awesome Oscillator.
- **Volatility and position:** Bollinger %B and bandwidth; Keltner position; ATR regime;
  Donchian breakout; **distance from the price to beat in volatility units**
  (`(price − priceToBeat) / (ATR × √timeLeft)`); time left in window; funding extreme.

### 5.3 From votes to a probability
- A **logistic model** combines the votes, the group scores and the distance/time
  features into **P(Up)**. It is trained on historical windows (section 7) with the label
  `TWAP_end ≥ TWAP_start`. The order-flow group gets a stronger prior weight, as the owner
  asked. The final weights are learned and shown in the admin view.
- **Calibration** (isotonic or Platt, fitted on a separate hold-out period) makes "68%"
  actually mean about 68% of such calls won.
- Separate models for 5m and 15m.
- Direction = the side with p > 0.5. `p` = calibrated win probability for that side.
- **Agreement** = how many indicators vote that direction ("27 / 31 agree"). It is shown
  to users and used as a grade gate (5.4).

### 5.4 Grade
Grade comes from the calibrated probability `p`, plus a minimum indicator agreement:

| Grade | p (initial, set from backtest) | Min agreement | Shown? |
|---|---|---|---|
| A+ | ≥ 0.70 | ≥ 70 % | yes |
| A | 0.64 – 0.70 | ≥ 62 % | yes |
| B | 0.58 – 0.64 | ≥ 55 % | yes |
| C / D | below | — | no; logged internally only |

The cut-offs are placeholders. The real values are set from the backtest so that each
grade's out-of-sample win rate lands in its band. Thresholds live in config, and every
change is versioned and shown on the track-record page ("model v3 since …").

### 5.5 The worth-it filter (the one use of Polymarket data)
At the moment of a potential callout:
- `ask` = current best ask for the called side's token on Polymarket.
- `fee` = Polymarket taker fee for that market, if any (config; check current fees).
- `edge = p − ask − fee`.
- **Publish only if `edge ≥ minEdge`** (default 0.04, i.e. 4¢ per $1 share, in config).
- The callout shows **"Worth it up to X¢"**, where `X = p − fee − minEdge`. Subscribers
  who arrive late know when the call is no longer worth taking. After publishing, the card
  shows a live "still worth it / price too high now" status.
- If Polymarket prices can't be read, nothing is published.

### 5.6 When a callout fires (owner asked for a recommendation)
**Decision (proposed): evaluate every second from window open until a cutoff. Publish at
the first moment both the grade (≥ B) and the worth-it filter pass. At most one callout
per market window.**
- Cutoff: 60 s before close for 5m, 180 s before close for 15m, so users have time to act.
  Configurable.
- Why: right at open, prices sit near 50¢ (cheap) but the bot knows least. Later it knows
  more, but the price has usually moved. The worth-it filter picks between these
  automatically. It fires early when there is a strong read at a good price, and later only
  if the edge is still there. Waiting for a fixed moment would throw away good calls on
  one side or the other.
- **Earliest call (owner asked):** about 5 s after window open. The bot is already
  watching flow before the window starts, so a strong read can be called almost at once.
  It waits only until the price to beat is set and the new market's Polymarket prices are
  readable. Callable range: **0:05 – 4:00 on 5m** and **0:05 – 12:00 on 15m**.
- **No switching (owner asked):** one call per window, never flipped and never withdrawn.
  Flipping would hand users two opposite bets and muddy the record. If indicators turn
  hard against a live call (the model's P for the called side drops below 0.45), the card
  and push alert show **"⚠ momentum turned against this call"**, so holders can choose to
  sell. The call is still graded on the settled outcome.
- **"Lock in profit" alert:** if the called side's best bid reaches ≥ 90¢ before close,
  users get an optional nudge to sell or hold. This never changes the grading.

### 5.7 Outcome and record
- After window close, the engine polls Gamma for the market's resolved outcome and
  records WIN/LOSS.
- **Entry price (builder's call, fixed before launch so it never changes):** at publish
  the engine logs the best ask, then 10 s later it snapshots the book and logs the
  **average fill price for a $100 buy**. Public ROI and the launch gate use the
  **10-second, $100 fill**, the realistic price a subscriber gets. The publish-time ask is
  kept for reference.
- The record is **append-only**. Each day's callouts are hashed into a chain.
  **The daily hash is committed automatically to a public GitHub repo (builder's call).**
  That gives an outside timestamp the owner can't quietly change. It is also shown on
  `/results`.

### 5.8 Hidden scalp tracking (owner decision: track, never show users)
- Users only ever get **hold-to-settle** calls.
- On every published call, the engine also runs a **shadow scalp**. Entry is the same
  10-second, $100 fill. Exit is the first of: take-profit, stop-loss, or time limit, read
  from the live Polymarket bid. Fees are charged on both entry and exit.
- Rules are config. Several rule sets can run at once (e.g. TP +15¢ / SL −12¢ / 90 s; TP
  +25¢ / SL −15¢ / 3 min; for 15m, longer limits up to the window end).
- Results appear **only on the admin page**: hold P&L vs each scalp rule set, by grade and
  market. This decides later whether scalp calls become a product.

## 6. What users see

### 6.1 Dashboard (`/app`, subscribers)
```
┌ DEXUP ─ [BTC 5m] [BTC 15m] ─────────── window closes 02:41 ─ ● live ┐
│                                              │  ▲ UP        A+        │
│  1-min BTC candles (switch to 15s)           │  win chance 72%        │
│  ┆ window start   ── price to beat ──        │  worth it up to 64¢    │
│  ┆        ▲A+ (purple marker)               │  Polymarket now: 55¢ ✓ │
│  ┆  ▼B (earlier window, ✅/❌ shown)          │  27 / 31 indicators    │
│                                              │  ▸ heavy buying +2.4σ  │
│  ▁▃▅▇ buy (purple) vs sell (grey) volume     │  ▸ above VWAP          │
│                                              │  ▸ RSI reclaimed 50    │
│                                              ├────────────────────────┤
│                                              │ today A+ 9/11 · A 14/20│
│                                              │ recent ✅✅❌✅✅      │
└──────────────────────────────────────────────┴────────────────────────┘
```
- **Chart:** TradingView Lightweight Charts. Candles, window start/end lines, the price-to-
  beat line, callout markers (▲/▼ with grade letter, turning ✅/❌ after settlement), and
  a buy-vs-sell volume pane.
- **Callout panel:** direction, grade, win chance, worth-it-up-to price, live Polymarket
  price with ✓/✗, indicator agreement meter, top 3 reasons in plain English, a countdown,
  and a "Open on Polymarket" link to the exact market.
- **No active call:** the panel shows "Scanning… no call worth taking yet" with a live
  agreement meter, so the screen never looks dead.
- **Alerts:** a sound while the tab is open, plus **web push notifications that arrive
  with the site closed** (desktop, and phones once the site is added to the home screen).
  A+-only option. Builder's call: Pro users can't miss a call with only a 60–180 s window.
- An indicator breakdown drawer (all 31 votes, grouped) for users who want detail.

### 6.2 Public pages
- **Landing (`/`):** hero with a live (delayed for free) chart and the last graded calls,
  headline stats taken straight from the record, how it works in 3 steps, pricing, FAQ,
  disclaimer.
- **Track record (`/results`):** win rate and simulated ROI by grade, market and model
  version; every callout ever made in a filterable table; CSV download; daily hash.
- **Pricing (`/pricing`), account (`/account`), legal (`/terms`, `/privacy`,
  `/disclaimer`).**
- **Share cards:** each settled callout has an image URL (purple/black card: market,
  direction, grade, entry price, result, timestamp, link to that call on `/results`) for
  posting on X. Cards can't be made for unsettled or hidden calls.

### 6.3 Look
Near-black background (#0B0712-ish), deep-purple surfaces, a vivid violet accent
(#8B5CF6-ish) for UP and for brand. DOWN uses a contrasting rose/red so direction is never
told by purple alone (color-blind safe). A clean sans for text and tabular numerals for
prices. Subtle glow on the live card only. Plain words everywhere, with no unexplained
jargon.

## 6.4 Venue and build order (owner decisions, 2026-12-13)
- **Build order (owner):** build everything (engine, site, accounts, billing) together, then
  let it run and improve it live. No separate edge study before building the site.
- **Venue (builder's call, owner may override):** international Polymarket
  (polymarket.com APIs as in section 3). The venue is a config setting so Polymarket US
  can be added later.

## 7. Backtesting and calibration (before launch)
- **History:** Binance public daily files (`data.binance.vision`, aggTrades for spot and
  futures) for at least 12 months. Coinbase and Bybit history where available. Features
  that need data we can't get historically (e.g. order-book imbalance, liquidations) are
  trained on what was **recorded live** once the engine runs. Until then they are left out
  of the model, or added with a small fixed weight.
- **Labels:** our own 60 s TWAP from exchange data, as a stand-in for Chainlink's. Measure
  how often the stand-in agrees with real Polymarket outcomes (from Gamma for past
  markets). That agreement rate is a reported number.
- **Walk-forward testing:** train on months 1–N, test on N+1. Report win rate per grade and
  calibration plots.
- **Edge backtest:** where Polymarket's historical prices for past markets are available
  (`/prices-history`), simulate the worth-it filter and report ROI. Where they aren't, the
  edge is first measured during paper trading.
- **Launch gate (builder's call on the statistics):** run in **private paper mode** until
  each shown grade has **≥ 100 live calls** (at least 2 weeks). Go public only when each
  grade's 90% confidence interval (Wilson) overlaps its band *and* the simulated ROI at
  the 10-second, $100 fill is positive. The admin page shows progress toward the gate.
  If the gate fails, the product doesn't launch as-is.

## 8. Accounts, plans, payments
- Email/Google login.
- **Free:** callouts shown 15 minutes late (after they've settled), full track record,
  share cards.
- **Pro (monthly):** live callouts, both markets, alerts, indicator breakdown. Annual at a
  discount.
- Stripe Checkout and the customer portal. Price is set in Stripe; the owner picks it.
- **Risk:** Stripe restricts betting-tips businesses and may refuse or freeze this
  account. Billing sits behind a small payment-provider interface, so a different
  provider can replace Stripe without touching the rest. Examples: crypto checkout, or a
  creator-subscription platform such as Whop. **Owner action:** apply to Stripe early and
  describe the product honestly.
- Live data reaches only Pro sessions. The server checks the plan on each real-time
  connection, not just in the page.

## 9. System shape
```
 Exchanges (Binance/Coinbase/Bybit) ──► ENGINE (Node, EU server, always on)
 Polymarket CLOB (prices only)      ──►   feeds → 1s bars → indicators → model
 Polymarket Gamma (outcomes)        ──►   → grade → worth-it filter → callout
                                          │ writes
                                          ▼
                                    Postgres (callouts, bars, results, users)
                                          │ pushes live events
                                          ▼
                                  WEB (Next.js) ──► browsers (WebSocket/SSE)
                                  Stripe webhooks, auth, share-card images
```
- Monorepo: `packages/core` (indicators, model, grading, shared types),
  `apps/engine`, `apps/backtest`, `apps/web`.
- The engine keeps 1 s bars for the last ~7 days for the chart and diagnostics, and
  stores 1 m bars long term.
- **Admin page:** feed health, model version, live calibration, recent hidden C/D calls,
  and a kill switch.

## 10. Legal and marketing guardrails (not legal advice; owner should get a lawyer's review before charging)
- Visible "Not financial advice. Prediction markets are risky. Past results don't
  guarantee future results." on the landing page, the dashboard footer and share cards.
- Terms cover: information only, no guarantee, user responsible for local law, and
  Polymarket's availability depending on where the user lives.
- Every stat in marketing links back to `/results`. No cherry-picked screenshots.

## 11. Success looks like
- Over ≥ 500 live calls, each grade's win rate sits inside its band.
- Simulated ROI at the logged asks is positive for each shown grade.
- A new visitor can say, from the dashboard alone, which way, how strong, the max price
  and how long is left.
- Uptime ≥ 99 % during market hours, with no calls during feed outages.

## 12. Later (not v1)
Scalp calls as a user-facing call type (if the hidden tracking proves they pay more);
Telegram/Discord alert bots; ETH/SOL markets; an auto-posting X bot for A+ results;
affiliate codes; a public API.

## 13. Left to the builder
Library choices within the stack (auth provider, ORM, state management, charting
details), exact indicator parameters, the database schema, hosting provider, test layout,
and how the logistic model is trained (any sound, reproducible method that runs in
TypeScript or ships its weights to it).
