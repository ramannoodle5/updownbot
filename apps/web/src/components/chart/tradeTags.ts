import type {
  IChartApiBase, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, Logical,
  PrimitivePaneViewZOrder, SeriesAttachedParameter, SeriesType, Time,
} from 'lightweight-charts';
import type { OHLCV } from '../../lib/bars';
import { buyTagText, logicalForTime, SELL_TAG, sellCandle, type ChartTrade } from '../../lib/chartData';

type Target = Parameters<IPrimitivePaneRenderer['draw']>[0];
type Ctx = CanvasRenderingContext2D;

/** Screen positions of one trade (media pixels); null where it is off the chart. */
interface Placed {
  t: ChartTrade;
  xBuy: number | null;
  /** The call candle's low (UP) or high (DOWN), where BUY points. */
  yBuy: number | null;
  /** The SELL candle (the early exit's, else the window's last); null while the call is open. */
  xSell: number | null;
  /** That candle's high (UP) or low (DOWN), where SELL points. */
  ySell: number | null;
}

interface Rect { x: number; y: number; w: number; h: number }

/** Signal sizes at scale 1 (a 12px label); everything scales with the zoom (see signalScale). */
const BASE = { font: 10, padX: 6, tagH: 17, gap: 2, pointer: 4, dotR: 3, dotGap: 2 } as const;
type Sizes = { -readonly [K in keyof typeof BASE]: number };

/**
 * How big the signals are for this zoom: they follow the candle width (bar spacing), a little
 * smaller zoomed out and a little bigger zoomed in, within 0.9x to 1.2x (a 9px to 12px label), so
 * they stay small next to the candles.
 */
export function signalScale(barSpacing: number): number {
  return Math.min(1.2, Math.max(0.9, 0.85 + barSpacing / 80));
}

function sizesAt(scale: number): Sizes {
  const out = {} as Sizes;
  for (const k of Object.keys(BASE) as (keyof Sizes)[]) out[k] = Math.round(BASE[k] * scale * 2) / 2;
  return out;
}
/** A trading chart's signal labels: solid green BUY, solid red SELL, white text. */
export const SIGNAL_COLORS = { buy: '#0B8A1F', sell: '#EE1C25', ink: '#FFFFFF' } as const;

const overlaps = (a: Rect, b: Rect, gap: number) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/** One signal to draw: its exact point (the candle's wick tip) and which side its label goes. */
interface Signal { text: string; x: number; y: number; above: boolean; fill: string }

const onPane = (x: number, y: number, pane: { width: number; height: number }) => x >= 0 && x <= pane.width && y >= 0 && y <= pane.height;

/**
 * Draws the signals like a trading chart's BUY/SELL indicator, pinned to their candles: a dot on
 * the exact wick tip, and a solid label whose pointer touches it. A label that would cover another
 * label or any signal's dot moves further away, and a thin line in its colour keeps it tied to its
 * dot. Signals off the visible chart (scrolled or zoomed away) are not drawn.
 */
function drawSignals(ctx: Ctx, signals: readonly Signal[], pane: { width: number; height: number }, z: Sizes): void {
  const { padX: PAD_X, tagH: TAG_H, gap: GAP, pointer: POINTER, dotR: DOT_R, dotGap: DOT_GAP } = z;
  const shown = signals.filter((g) => onPane(g.x, g.y, pane));
  // Every dot is kept clear, so no label hides where another trade happened.
  const taken: Rect[] = shown.map((g) => ({ x: g.x - DOT_R - 1, y: g.y - DOT_R - 1, w: DOT_R * 2 + 2, h: DOT_R * 2 + 2 }));
  ctx.save();
  ctx.font = `700 ${z.font}px Inter, ui-sans-serif, system-ui, sans-serif`;
  for (const g of shown) {
    const w = Math.ceil(ctx.measureText(g.text).width) + PAD_X * 2;
    const left = Math.round(Math.min(Math.max(2, g.x - w / 2), pane.width - w - 2));
    // The nearest free spot on its own side, else on the other side of the dot (near the chart's
    // top or bottom edge), else beside the dot even if it overlaps.
    const spot = (side: boolean): Rect | null => {
      const tipY = side ? g.y - DOT_R - DOT_GAP : g.y + DOT_R + DOT_GAP;
      for (let i = 0; i < 12; i++) {
        const y = Math.round(side ? tipY - POINTER - TAG_H - i * (TAG_H + GAP) : tipY + POINTER + i * (TAG_H + GAP));
        if (y < 2 || y > pane.height - TAG_H - 2) return null;
        const c: Rect = { x: left, y, w, h: TAG_H };
        if (!taken.some((o) => overlaps(c, o, GAP))) return c;
      }
      return null;
    };
    const mine = spot(g.above);
    const flipped = mine ? null : spot(!g.above);
    const above = mine || !flipped ? g.above : !g.above;
    const tip = above ? g.y - DOT_R - DOT_GAP : g.y + DOT_R + DOT_GAP;
    const r: Rect = mine ?? flipped ?? { x: left, y: Math.min(Math.max(2, Math.round(above ? tip - POINTER - TAG_H : tip + POINTER)), pane.height - TAG_H - 2), w, h: TAG_H };
    taken.push(r);

    const edge = above ? r.y + TAG_H : r.y;
    const px = Math.min(Math.max(r.x + POINTER + 2, g.x), r.x + w - POINTER - 2);
    const pointerTip = above ? edge + POINTER : edge - POINTER;
    ctx.fillStyle = g.fill;
    ctx.strokeStyle = g.fill;
    // Moved away: a thin line from the pointer back to the dot.
    if (Math.abs(pointerTip - tip) > 1 || px !== g.x) {
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px, pointerTip);
      ctx.lineTo(g.x, tip);
      ctx.stroke();
    }
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.beginPath();
    ctx.moveTo(px - POINTER, edge);
    ctx.lineTo(px + POINTER, edge);
    ctx.lineTo(px, pointerTip);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = SIGNAL_COLORS.ink;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(g.text, r.x + w / 2, r.y + TAG_H / 2 + 0.5);
  }
  // The dots last, on top of everything: exactly where the trade was bought or sold.
  for (const g of shown) {
    ctx.beginPath();
    ctx.arc(g.x, g.y, DOT_R, 0, Math.PI * 2);
    ctx.fillStyle = g.fill;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = SIGNAL_COLORS.ink;
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Series primitive: each call as a trading chart's signals, like a BUY/SELL indicator. A green
 * "BUY UP" label under the call candle's low (a DOWN call: "BUY DOWN" over its high), and a red
 * "SELL" label opposite it where the trade ended: the early-exit candle, else the window's last
 * candle. An open call shows only its BUY (the card says when to sell). Labels never overlap (the
 * newest is placed first, nearest its candle).
 */
export class TradeTags implements ISeriesPrimitive<Time> {
  private chart: IChartApiBase<Time> | null = null;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdate: (() => void) | null = null;
  private trades: readonly ChartTrade[] = [];
  private bars: readonly OHLCV[] = [];
  private intervalSec = 60;
  private placed: Placed[] = [];
  private scale = 1;

  private readonly view: IPrimitivePaneView = {
    zOrder: (): PrimitivePaneViewZOrder => 'top',
    renderer: (): IPrimitivePaneRenderer => ({ draw: (t) => this.draw(t) }),
  };

  set(trades: readonly ChartTrade[], bars: readonly OHLCV[], intervalSec: number): void {
    this.trades = trades;
    this.bars = bars;
    this.intervalSec = intervalSec;
    this.requestUpdate?.();
  }

  attached(p: SeriesAttachedParameter<Time>): void {
    this.chart = p.chart;
    this.series = p.series;
    this.requestUpdate = p.requestUpdate;
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
  }

  updateAllViews(): void {
    const ts = this.chart?.timeScale();
    const series = this.series;
    if (!ts || !series) {
      this.placed = [];
      return;
    }
    this.scale = signalScale(ts.options().barSpacing);
    const iv = this.intervalSec;
    const x = (t: number): number | null => {
      const l = logicalForTime(this.bars, t, iv);
      return l === null ? null : ts.logicalToCoordinate(l as Logical);
    };
    const byT = new Map(this.bars.map((b) => [b.t, b]));
    const lastBarT = this.bars.at(-1)?.t ?? null;
    this.placed = this.trades.map((t) => {
      const up = t.direction === 'UP';
      const buyT = Math.floor(t.entrySec / iv) * iv;
      const buyBar = byT.get(buyT);
      const sellT = sellCandle(t, iv, lastBarT);
      const sellBar = sellT === null ? undefined : byT.get(sellT);
      return {
        t,
        xBuy: buyBar ? x(buyT) : null,
        yBuy: buyBar ? series.priceToCoordinate(up ? buyBar.l : buyBar.h) : null,
        xSell: sellBar && sellT !== null ? x(sellT) : null,
        ySell: sellBar ? series.priceToCoordinate(up ? sellBar.h : sellBar.l) : null,
      };
    });
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [this.view];
  }

  private draw(target: Target): void {
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const signals: Signal[] = [];
      // Newest first: it gets the spot nearest its candle.
      for (const p of [...this.placed].reverse()) {
        const up = p.t.direction === 'UP';
        // BUY: UP under the candle's low (buy low), DOWN over its high.
        if (p.xBuy !== null && p.yBuy !== null) signals.push({ text: buyTagText(p.t), x: p.xBuy, y: p.yBuy, above: !up, fill: SIGNAL_COLORS.buy });
        // SELL: opposite the BUY (UP: over the high, sell high).
        if (p.xSell !== null && p.ySell !== null) signals.push({ text: SELL_TAG, x: p.xSell, y: p.ySell, above: up, fill: SIGNAL_COLORS.sell });
      }
      drawSignals(ctx, signals, { width: mediaSize.width, height: mediaSize.height }, sizesAt(this.scale));
    });
  }
}
