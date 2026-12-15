'use client';

import type { MarketKind, MarketWindow } from '@dexup/core';
import {
  CandlestickSeries, ColorType, createChart, CrosshairMode, HistogramSeries, LineStyle,
  type IChartApi, type IPriceLine, type ISeriesApi, type Time, type UTCTimestamp,
} from 'lightweight-charts';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ResultSummary } from '../../../../engine/src/bus.ts';
import { INTERVAL_SEC, type ChartInterval, type OHLCV } from '../../lib/bars';
import { buildTrades, buyLabel, CHART_COLORS, chartPalette, sellLabel, toCandles, toVolume, tradesInRange, withAlpha, type ChartPalette } from '../../lib/chartData';
import { cn } from '../../lib/cn';
import type { CallState, LiveEvent } from '../../lib/live';
import { TradeTags } from './tradeTags';
import { WindowLines } from './windowLines';

export type { ChartInterval } from '../../lib/bars';

const NO_EVENTS: LiveEvent[] = [];
/** Up candles and buy volume in a trading chart's green (down candles stay the theme's red). */
const CANDLE_UP = '#22C55E';

export interface LiveChartProps {
  kind: MarketKind;
  bars: OHLCV[];
  interval: ChartInterval;
  window: MarketWindow | null;
  priceToBeat: number | null;
  priceToBeatEst: boolean;
  calls: CallState[];
  results: ResultSummary[];
  /** Live call events (the early SELL). */
  events?: LiveEvent[];
  className?: string;
}

interface Api {
  chart: IChartApi;
  candles: ISeriesApi<'Candlestick'>;
  buy: ISeriesApi<'Histogram'>;
  sell: ISeriesApi<'Histogram'>;
  tags: TradeTags;
  lines: WindowLines;
  ptb: IPriceLine | null;
  /** First bar time and length last drawn, to update incrementally when only the tail moved. */
  drawn: { first: number; len: number; interval: ChartInterval } | null;
}

const ts = (t: number) => t as UTCTimestamp;
const hhmm = (t: number, seconds: boolean) =>
  new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) });

const INTERVAL_LABEL: Record<ChartInterval, string> = {
  '1s': '1-second', '15s': '15-second', '1m': '1-minute', '5m': '5-minute', '15m': '15-minute', '1h': '1-hour',
};

export function priceToBeatTitle(est: boolean): string {
  return est ? 'price to beat (est.)' : 'price to beat';
}

/**
 * Live BTC chart (lightweight-charts v5): candles, a buy (violet, up) vs sell (muted, down) volume
 * pane, the price-to-beat line, window start/close lines, and each call as a trading chart's
 * signals: a green BUY label at its candle and a red SELL label where it ended (sold early, or held
 * to the close).
 */
export function LiveChart({ kind, bars, interval, window, priceToBeat, priceToBeatEst, calls, results, events = NO_EVENTS, className }: LiveChartProps) {
  const el = useRef<HTMLDivElement>(null);
  const api = useRef<Api | null>(null);
  const [palette, setPalette] = useState<ChartPalette>(CHART_COLORS);
  const intervalSec = INTERVAL_SEC[interval];
  const trades = useMemo(
    () => tradesInRange(buildTrades(calls, results, kind, events), bars, intervalSec),
    [calls, results, intervalSec, kind, bars, events],
  );

  useEffect(() => {
    const node = el.current;
    if (!node) return;
    // Theme tokens, read from CSS so the chart follows globals.css.
    const css = getComputedStyle(document.documentElement);
    const P = chartPalette((name) => css.getPropertyValue(name));
    setPalette(P);
    const chart = createChart(node, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: P.muted,
        fontFamily: 'Inter, ui-sans-serif, system-ui, sans-serif',
        attributionLogo: true,
        panes: { separatorColor: P.border, enableResize: false },
      },
      grid: { vertLines: { color: withAlpha(P.border, 0.45) }, horzLines: { color: withAlpha(P.border, 0.45) } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: P.border },
      timeScale: {
        borderColor: P.border,
        timeVisible: true,
        rightOffset: 6,
        tickMarkFormatter: (t: Time) => (typeof t === 'number' ? hhmm(t, false) : null),
      },
      localization: { timeFormatter: (t: Time) => (typeof t === 'number' ? hhmm(t, true) : '') },
    });
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: CANDLE_UP,
      borderUpColor: CANDLE_UP,
      wickUpColor: CANDLE_UP,
      downColor: P.down,
      borderDownColor: P.down,
      wickDownColor: P.down,
      priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
    });
    const vol = { priceFormat: { type: 'volume' as const }, priceLineVisible: false, lastValueVisible: false };
    const buy = chart.addSeries(HistogramSeries, { ...vol, color: withAlpha(CANDLE_UP, 0.6) }, 1);
    const sell = chart.addSeries(HistogramSeries, { ...vol, color: withAlpha(P.muted, 0.4) }, 1);
    chart.panes()[1]?.setStretchFactor(0.28);
    buy.priceScale().applyOptions({ scaleMargins: { top: 0.15, bottom: 0.05 } });
    const lines = new WindowLines(P);
    candles.attachPrimitive(lines);
    const tags = new TradeTags();
    candles.attachPrimitive(tags);
    api.current = { chart, candles, buy, sell, tags, lines, ptb: null, drawn: null };
    return () => {
      api.current = null;
      chart.remove();
    };
  }, []);

  // Bars: full redraw when the series changes shape, otherwise only the last candle moves.
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const first = bars[0]?.t ?? 0;
    const d = a.drawn;
    const last = bars.at(-1);
    const sameHead = d && d.interval === interval && d.first === first;
    if (last && sameHead && (bars.length === d.len || bars.length === d.len + 1)) {
      a.candles.update({ time: ts(last.t), open: last.o, high: last.h, low: last.l, close: last.c });
      a.buy.update({ time: ts(last.t), value: last.buyVol });
      a.sell.update({ time: ts(last.t), value: -last.sellVol });
    } else {
      const v = toVolume(bars);
      a.candles.setData(toCandles(bars).map((c) => ({ ...c, time: ts(c.time) })));
      a.buy.setData(v.buy.map((p) => ({ ...p, time: ts(p.time) })));
      a.sell.setData(v.sell.map((p) => ({ ...p, time: ts(p.time) })));
      if (!d || d.interval !== interval) {
        a.chart.applyOptions({ timeScale: { secondsVisible: intervalSec < 60 } });
        a.chart.timeScale().scrollToRealTime();
      }
    }
    a.drawn = { first, len: bars.length, interval };
    a.lines.set(window, bars, intervalSec);
  }, [bars, interval, intervalSec, window]);

  // While a call is open its own line marks the price to beat, and the line's "price to beat" text
  // would sit on top of the call's BUY tag (the call candle is at the right edge): the text goes.
  const openCall = trades.some((t) => t.outcome === null && !t.exit);
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    if (a.ptb) a.candles.removePriceLine(a.ptb);
    a.ptb = priceToBeat === null ? null : a.candles.createPriceLine({
      price: priceToBeat,
      color: palette.up,
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: true,
      title: openCall ? '' : priceToBeatTitle(priceToBeatEst),
    });
  }, [priceToBeat, priceToBeatEst, palette, openCall]);

  useEffect(() => {
    api.current?.tags.set(trades, bars, intervalSec);
  }, [trades, bars, intervalSec]);

  const tagText = trades.map((t) => `${buyLabel(t)} | ${sellLabel(t)}`).join('|');

  return (
    <div
      ref={el}
      data-testid="live-chart"
      data-markers={tagText}
      data-price-to-beat={priceToBeat === null ? '' : `${priceToBeat}${priceToBeatEst ? ' est' : ''}`}
      role="img"
      aria-label={`Live Bitcoin ${INTERVAL_LABEL[interval]} chart with callout markers`}
      className={cn('relative h-full w-full', className)}
    />
  );
}
