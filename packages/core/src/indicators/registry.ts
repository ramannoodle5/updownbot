import * as ta from '../ta';
import type { Bar, Venue } from '../types';
import type { FeatureContext, Group } from './context';

export interface Indicator {
  id: string;
  group: Group;
  label: string;
  reasonUp: string;
  reasonDown: string;
  /** Vote in [-1, 1] (+ = UP); 0 when data is missing or still warming up. Never NaN. */
  vote(ctx: FeatureContext): number;
}

/*
 * Bar frames
 * - flow:     1s bars, rolling windows counted in seconds (no partial-bar distortion of volume).
 * - fast trend / momentum / bands (emaCross, supertrend, psar, linreg, rsi7, stochRsi, stoch,
 *   willr, bbPctB): 15s bars, i.e. a few minutes of context, matching the 5m/15m horizon.
 * - slow context (ema50Pos, macdHist, adxDmi, ichimoku, rsi14, cci, roc, mfi, keltnerPos,
 *   donchianBreak): 1m bars.
 * The last 15s/1m bar is the in-progress one, so price-based votes see the current price.
 *
 * Vote scaling (one rule per family): vote = tanh(raw / scale), scale = the raw signal's typical
 * magnitude; oscillators map their neutral line to 0 and are clamped.
 * - CVD 30s/1m/3m: block delta / RMS of the non-overlapping block deltas over the last 15 min.
 * - takerRatio: (buyShare − 0.5) / 0.1 over 60s.
 * - deltaZ: t-stat of the 60s delta against zero flow, Σδ / (σ_1s·√60) with σ over 15 min; scale 2.
 * - whaleImb, bookImb: already ratios in [-1, 1], used as is.
 * - venueAgree: sign(overall 60s δ) × (2f − 1), f = share of active venues whose 60s δ has that sign.
 * - futSpotDiv: (fut δ − spot δ) / total 60s volume; scale 0.1.
 * - volSpike: last 15s delta / mean 15s volume of the previous 20 blocks; scale 0.5.
 * - obvSlope: 60-bar OBV slope / mean 1s volume; scale 0.3.
 * - vwapDist: (close − vwap) / stdev of the same closes.
 * - price-distance trend votes: distance / ATR(14) of the same frame (ema50Pos 2·ATR,
 *   macdHist 0.5·ATR, linreg slope 0.2·ATR per bar); DMI spread / 20 weighted by min(1, ADX/25).
 * - RSI, MFI: (x − 50) / 25. Stoch, StochRSI: (k − 50) / 50. Williams %R: (r + 50) / 50.
 *   CCI: cci / 100. ROC: roc / RMS of its last 30 values. %B: (b − 0.5)·2.
 *   Keltner: (c − mid) / (upper − mid). Donchian: channel position mapped to [-1, 1].
 */

const VENUES: Venue[] = ['binance-fut', 'binance-spot', 'coinbase', 'bybit'];
const REF_1S = 900; // 15 min of 1s bars as the reference for flow scales

/** Clamp to [-1, 1]; NaN/±Infinity → 0; -0 → 0. */
const clamp1 = (x: number): number => (Number.isFinite(x) ? Math.max(-1, Math.min(1, x)) + 0 : 0);
const squash = (raw: number, scale: number): number =>
  Number.isFinite(raw) && Number.isFinite(scale) && scale > 0 ? Math.tanh(raw / scale) : 0;
const last = (a: number[]): number => (a.length ? a[a.length - 1]! : NaN);
const tail = <T>(a: T[], n: number): T[] => a.slice(Math.max(0, a.length - n));
const sum = <T>(a: T[], f: (x: T) => number): number => a.reduce((s, x) => s + f(x), 0);
const mean = (a: number[]): number => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
const stdev = (a: number[]): number => {
  const m = mean(a);
  return Math.sqrt(mean(a.map((x) => (x - m) ** 2)));
};
const rms = (a: number[]): number => Math.sqrt(mean(a.map((x) => x * x)));
const delta = (b: Bar): number => b.buyVol - b.sellVol;
const volume = (b: Bar): number => b.buyVol + b.sellVol;
const closes = (bars: Bar[]): number[] => bars.map((b) => b.c);
const lastClose = (bars: Bar[]): number => (bars.length ? bars[bars.length - 1]!.c : NaN);
const atrLast = (bars: Bar[], n = 14): number => last(ta.atr(bars, n));

function cvd(bars1s: Bar[], n: number): number {
  if (bars1s.length < n) return 0;
  const hist = tail(bars1s, Math.max(REF_1S, n));
  const blocks: number[] = []; // newest first
  for (let end = hist.length; end >= n; end -= n) blocks.push(sum(hist.slice(end - n, end), delta));
  return squash(blocks[0]!, rms(blocks));
}

function takerRatio(bars1s: Bar[]): number {
  const w = tail(bars1s, 60);
  const b = sum(w, (x) => x.buyVol);
  const v = sum(w, volume);
  return v === 0 ? 0 : squash(b / v - 0.5, 0.1);
}

function deltaZ(bars1s: Bar[]): number {
  if (bars1s.length < 60) return 0;
  const sd = stdev(tail(bars1s, REF_1S).map(delta));
  const d60 = sum(tail(bars1s, 60), delta);
  if (sd === 0) return 0; // degenerate (e.g. no flow at all): no information
  return squash(d60 / (sd * Math.sqrt(60)), 2);
}

function whaleImb(bars1s: Bar[]): number {
  const w = tail(bars1s, 180);
  const bb = sum(w, (x) => x.bigBuyVol);
  const bs = sum(w, (x) => x.bigSellVol);
  return bb + bs === 0 ? 0 : (bb - bs) / (bb + bs);
}

function venueAgree(bars1s: Bar[]): number {
  const w = tail(bars1s, 60);
  if (sum(w, volume) === 0) return 0;
  const overall = Math.sign(sum(w, delta));
  if (overall === 0) return 0;
  // Bars carry no per-venue volume; a venue counts as active if it had any nonzero delta in the window.
  const active = VENUES.filter((v) => sum(w, (x) => Math.abs(x.venueDelta[v])) > 0);
  if (!active.length) return 0;
  const f = active.filter((v) => Math.sign(sum(w, (x) => x.venueDelta[v])) === overall).length / active.length;
  return overall * (2 * f - 1);
}

function futSpotDiv(bars1s: Bar[]): number {
  const w = tail(bars1s, 60);
  const v = sum(w, volume);
  if (v === 0) return 0;
  const div = sum(w, (x) => x.venueDelta['binance-fut']) - sum(w, (x) => x.venueDelta['binance-spot']);
  return squash(div / v, 0.1);
}

function volSpike(bars1s: Bar[]): number {
  const n = 15;
  const k = 20;
  if (bars1s.length < n * (k + 1)) return 0;
  const w = tail(bars1s, n * (k + 1));
  const prevVols: number[] = [];
  for (let i = 0; i < k; i++) prevVols.push(sum(w.slice(i * n, (i + 1) * n), volume));
  return squash(sum(w.slice(k * n), delta) / mean(prevVols), 0.5);
}

function obvSlope(bars1s: Bar[]): number {
  if (bars1s.length < 61) return 0;
  const w = tail(bars1s, 300);
  const slope = last(ta.linregSlope(ta.obv(w), 60));
  return squash(slope / mean(w.map(volume)), 0.3);
}

function vwapDist(ctx: FeatureContext): number {
  let w = ctx.bars1s.filter((b) => b.t >= ctx.window.start);
  if (w.length < 30) w = tail(ctx.bars1s, 300);
  if (!w.length) return 0;
  return squash(lastClose(w) - last(ta.vwap(w)), stdev(closes(w)));
}

function bookImb(ctx: FeatureContext): number {
  if (!ctx.book) return 0;
  const bid = sum(ctx.book.bids.slice(0, 10), (l) => l[1]);
  const ask = sum(ctx.book.asks.slice(0, 10), (l) => l[1]);
  return bid + ask === 0 ? 0 : (bid - ask) / (bid + ask);
}

function emaCross(bars: Bar[]): number {
  const c = closes(bars);
  return squash(last(ta.ema(c, 9)) - last(ta.ema(c, 21)), atrLast(bars));
}

function ema50Pos(bars: Bar[]): number {
  return squash(lastClose(bars) - last(ta.ema(closes(bars), 50)), 2 * atrLast(bars));
}

function macdHist(bars: Bar[]): number {
  return squash(last(ta.macd(closes(bars), 12, 26, 9).hist), 0.5 * atrLast(bars));
}

function adxDmi(bars: Bar[]): number {
  const d = ta.adx(bars, 14);
  return squash(last(d.pdi) - last(d.mdi), 20) * Math.min(1, last(d.adx) / 25);
}

function supertrend(bars: Bar[]): number {
  const s = ta.supertrend(bars, 10, 3);
  const dir = s.dir[s.dir.length - 1] ?? 0;
  return dir * squash(Math.abs(lastClose(bars) - last(s.line)), atrLast(bars, 10));
}

function ichimoku(bars: Bar[]): number {
  const { tenkan, kijun } = ta.ichimoku(bars, 9, 26);
  const a = atrLast(bars);
  return 0.5 * squash(last(tenkan) - last(kijun), a) + 0.5 * squash(lastClose(bars) - last(kijun), a);
}

function psar(bars: Bar[]): number {
  const p = ta.psar(bars);
  const dir = p.dir[p.dir.length - 1] ?? 0;
  return dir * squash(Math.abs(lastClose(bars) - last(p.sar)), atrLast(bars));
}

function linreg(bars: Bar[]): number {
  return squash(last(ta.linregSlope(closes(bars), 20)), 0.2 * atrLast(bars));
}

const rsiVote = (bars: Bar[], n: number): number => (last(ta.rsi(closes(bars), n)) - 50) / 25;

function rocVote(bars: Bar[]): number {
  const r = ta.roc(closes(bars), 5).filter((x) => !Number.isNaN(x));
  return squash(last(r), rms(tail(r, 30)));
}

function keltnerPos(bars: Bar[]): number {
  const k = ta.keltner(bars, 20, 2);
  const half = last(k.upper) - last(k.mid);
  return half > 0 ? (lastClose(bars) - last(k.mid)) / half : 0;
}

function donchianBreak(bars: Bar[]): number {
  const d = ta.donchian(bars, 20);
  const width = last(d.upper) - last(d.lower);
  return width > 0 ? (2 * (lastClose(bars) - last(d.lower))) / width - 1 : 0;
}

const def = (
  id: string,
  group: Group,
  label: string,
  reasonUp: string,
  reasonDown: string,
  fn: (ctx: FeatureContext) => number,
): Indicator => ({ id, group, label, reasonUp, reasonDown, vote: (ctx) => clamp1(fn(ctx)) });

export const INDICATORS: Indicator[] = [
  // flow (12)
  def('cvd30s', 'flow', 'Buy/sell delta, 30s', 'Buyers in control over the last 30 seconds', 'Sellers in control over the last 30 seconds', (c) => cvd(c.bars1s, 30)),
  def('cvd1m', 'flow', 'Buy/sell delta, 1m', 'Heavy buying in the last minute', 'Heavy selling in the last minute', (c) => cvd(c.bars1s, 60)),
  def('cvd3m', 'flow', 'Buy/sell delta, 3m', 'Steady net buying over 3 minutes', 'Steady net selling over 3 minutes', (c) => cvd(c.bars1s, 180)),
  def('takerRatio', 'flow', 'Taker buy ratio', 'Most market orders are buys', 'Most market orders are sells', (c) => takerRatio(c.bars1s)),
  def('deltaZ', 'flow', 'Delta z-score', 'Unusually strong buying pressure', 'Unusually strong selling pressure', (c) => deltaZ(c.bars1s)),
  def('whaleImb', 'flow', 'Whale trades', 'Large traders are buying', 'Large traders are selling', (c) => whaleImb(c.bars1s)),
  def('venueAgree', 'flow', 'Exchange agreement', 'Buying across all major exchanges', 'Selling across all major exchanges', (c) => venueAgree(c.bars1s)),
  def('futSpotDiv', 'flow', 'Futures vs spot', 'Futures traders buying harder than spot', 'Futures traders selling harder than spot', (c) => futSpotDiv(c.bars1s)),
  def('volSpike', 'flow', 'Volume spike', 'Volume surge led by buyers', 'Volume surge led by sellers', (c) => volSpike(c.bars1s)),
  def('obvSlope', 'flow', 'On-balance volume', 'Volume flowing in on up-ticks', 'Volume flowing out on down-ticks', (c) => obvSlope(c.bars1s)),
  def('vwapDist', 'flow', 'VWAP distance', 'Price above VWAP', 'Price below VWAP', vwapDist),
  def('bookImb', 'flow', 'Order book imbalance', 'More bids than asks in the order book', 'More asks than bids in the order book', bookImb),
  // trend (8)
  def('emaCross', 'trend', 'EMA 9/21', 'Fast average above slow average', 'Fast average below slow average', (c) => emaCross(c.bars15s)),
  def('ema50Pos', 'trend', 'EMA 50', 'Price above the 50-minute average', 'Price below the 50-minute average', (c) => ema50Pos(c.bars1m)),
  def('macdHist', 'trend', 'MACD histogram', 'MACD momentum turning up', 'MACD momentum turning down', (c) => macdHist(c.bars1m)),
  def('adxDmi', 'trend', 'ADX / DMI', 'Strong trend with buyers dominant', 'Strong trend with sellers dominant', (c) => adxDmi(c.bars1m)),
  def('supertrend', 'trend', 'Supertrend', 'Supertrend is up', 'Supertrend is down', (c) => supertrend(c.bars15s)),
  def('ichimoku', 'trend', 'Ichimoku', 'Ichimoku conversion line above base line', 'Ichimoku conversion line below base line', (c) => ichimoku(c.bars1m)),
  def('psar', 'trend', 'Parabolic SAR', 'Parabolic SAR below price', 'Parabolic SAR above price', (c) => psar(c.bars15s)),
  def('linreg', 'trend', 'Regression slope', 'Price trending up', 'Price trending down', (c) => linreg(c.bars15s)),
  // momentum (8)
  def('rsi7', 'momentum', 'RSI 7', 'Short-term RSI shows buying momentum', 'Short-term RSI shows selling momentum', (c) => rsiVote(c.bars15s, 7)),
  def('rsi14', 'momentum', 'RSI 14', 'RSI above 50', 'RSI below 50', (c) => rsiVote(c.bars1m, 14)),
  def('stochRsi', 'momentum', 'Stochastic RSI', 'Stochastic RSI rising', 'Stochastic RSI falling', (c) => (last(ta.stochRsi(closes(c.bars15s), 14, 3, 3).k) - 50) / 50),
  def('stoch', 'momentum', 'Stochastic', 'Price near the top of its recent range', 'Price near the bottom of its recent range', (c) => (last(ta.stoch(c.bars15s, 14, 3).k) - 50) / 50),
  def('cci', 'momentum', 'CCI', 'CCI shows upward momentum', 'CCI shows downward momentum', (c) => squash(last(ta.cci(c.bars1m, 20)), 100)),
  def('willr', 'momentum', 'Williams %R', 'Closing near recent highs', 'Closing near recent lows', (c) => (last(ta.willr(c.bars15s, 14)) + 50) / 50),
  def('roc', 'momentum', 'Rate of change', 'Price rising over the last 5 minutes', 'Price falling over the last 5 minutes', (c) => rocVote(c.bars1m)),
  def('mfi', 'momentum', 'Money flow index', 'Money flowing in', 'Money flowing out', (c) => (last(ta.mfi(c.bars1m, 14)) - 50) / 25),
  // vol (3)
  def('bbPctB', 'vol', 'Bollinger %B', 'Price in the upper Bollinger band', 'Price in the lower Bollinger band', (c) => (last(ta.bollinger(closes(c.bars15s), 20, 2).pctB) - 0.5) * 2),
  def('keltnerPos', 'vol', 'Keltner position', 'Price in the upper Keltner channel', 'Price in the lower Keltner channel', (c) => keltnerPos(c.bars1m)),
  def('donchianBreak', 'vol', 'Donchian channel', 'Price pushing the 20-minute high', 'Price pushing the 20-minute low', (c) => donchianBreak(c.bars1m)),
];
