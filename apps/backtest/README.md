# @dexup/backtest

Historical data, training, calibration and reports for the DexUp models. Run every command from
the repo root. Data goes to `apps/backtest/data/` and reports to `apps/backtest/reports/`; both are
gitignored. Trained models are written to `packages/core/src/models/{kind}.json`, which IS committed
(the engine loads it with `loadModel`).

## 1. Download Binance history

```sh
npm run -w @dexup/backtest download -- --from 2025-12-01 --to 2026-12-01
```

Fetches the daily BTCUSDT aggTrades zips for USDⓈ-M futures and spot from data.binance.vision
into `data/raw/{futures,spot}/` (both dates inclusive; `--to` defaults to yesterday). Each zip is
checked against its `.CHECKSUM`; files already present are skipped. Futures only:
`--markets futures`.

## 2. Build 1-second bars

```sh
npm run -w @dexup/backtest bars -- --from 2025-12-01 --to 2026-12-01
```

Writes `data/bars/YYYY-MM-DD.bin` (Float64 columns). Prices come from futures; spot adds its volume
and per-venue delta when its zip exists. `--force` rebuilds existing days.

## 3. Train

```sh
npm run -w @dexup/backtest train -- --kind 5m
npm run -w @dexup/backtest train -- --kind 15m
```

- Samples every 5 s inside `[start+5, end−cutoff]` of each window, with 18,000 s of warm-up.
  Label = exchange `twap60(end) ≥ twap60(start)`; windows whose start or end TWAP span has
  fewer than 30 traded seconds are skipped. Rows are cached per day under
  `data/cache/dataset/{kind}-s{step}-{hash}/`, where the hash covers the core sources and the
  dataset builder, so changed feature code never reuses stale rows (`--rebuild` forces it).
  Built in parallel (`--workers N`, default cores − 1).
- Prices are Binance-futures prices, and so are the live engine's distZ last price and its
  estimated price to beat (futures-only twap60; mixed series only while futures are stale).
  Over 2026-12-06..12-12 the futures twap60 at 5m window starts sat a median $7.77 above
  Coinbase (|gap| median $11.84, p95 $34.44; Coinbase from 1m candles).
- Walk-forward: monthly folds by default (for each test month: train on every month before the
  calibration month, calibrate on the month just before the test month, test on it).
  `--fold week` (ISO weeks) or `--fold day` use shorter periods; `--last-folds N` keeps only the
  last N folds (e.g. 7 days with `--fold day --last-folds 1`: train days 1–5, calibrate day 6,
  test day 7).
- Calibration: isotonic on raw scores, blocks of ≥ 200 samples and ≥ 20 windows, rates shrunk
  `(k+1)/(n+2)`, equal-rate runs compressed. Core clamps P(up) to `config.pClamp`.
- Each fold's test windows are replayed through the callout state machine with Polymarket
  price history + 0.01 as the ask (edge simulation). `--no-edge` skips it. One-minute price
  history is only kept about 7 days, so older windows are skipped and counted. Prices more than
  60 s past their bucket are treated as missing. ROI is reported twice: optimistic (last closed
  bucket at publish + 10 s) and pessimistic (the bucket containing it), with a window-level
  bootstrap 90% interval; win rates carry Wilson 95% intervals. Backtest ROI is an estimate,
  not a customer number. Real ROI comes from paper-mode fills.
- Final model: weights fit on all data, isotonic calibration on cross-fitted predictions.
  Writes `reports/{kind}-{date}.md` and `packages/core/src/models/{kind}.json`
  (version `{kind}-YYYYMMDD`, with `trainFrom`/`trainTo`), then checks that `loadModel(kind)`
  reads it.
- Options: `--from/--to` (default: all days with bars), `--step 5`, `--l2`, `--epochs`, `--lr`.

## 4. Check labels and edge against Polymarket

```sh
npm run -w @dexup/backtest verify-labels -- --kind 5m --hours 6
npm run -w @dexup/backtest edge-sim -- --kind 5m --hours 6
```

`verify-labels` compares our exchange-TWAP labels with the settled Polymarket outcomes (Gamma).
`edge-sim` replays the committed model over those windows with historical prices; it refuses a
range that overlaps the model's `trainFrom..trainTo` unless `--allow-in-sample` is passed, and
then labels every output line IN-SAMPLE. Both take
`--from/--to` or `--hours N` (the last N hours of the downloaded data). Polymarket responses for
settled markets are cached under `data/cache/polymarket/`.

## 5. Per-market thresholds (`tune`)

```sh
npm run -w @dexup/backtest tune -- --calib-from 2026-12-03 --valid-from 2026-12-07 --test-from 2026-12-10 --to 2026-12-13
```

Chooses each market's grade cutoffs (`config.gradesByKind`) and minimum edge (`config.minEdgeByKind`)
without touching the committed models. It trains a tuning model on the days before `--calib-from`,
calibrates it on `--calib-from..--valid-from`, prices every window of the validation and test days as
`edge-sim` does, then grid-searches the B cutoff (win chance and agreement) and minEdge on the
validation days only: best pessimistic ROI (smoothed over neighbouring grid cells), subject to at least
30 calls a week, a B-or-better win rate of at least 60%, and each grade's validation win rate inside its
band. A and A+ are then set as close to the shared cutoffs as the bands allow. The test days are only
reported (before vs after, with confidence intervals). Writes `reports/tune-{date}.md` and `.json`,
which also hold a distZ horizon check (does the √(time left) scaling fit early and late in a window).
Options: `--kind 5m|15m` (default both), `--step 5`, `--workers N`. Polymarket keeps about 7 days of
1-minute prices, so the validation and test days must be recent.
