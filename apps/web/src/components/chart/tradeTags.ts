import type {
  IChartApiBase, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, Logical,
  PrimitivePaneViewZOrder, SeriesAttachedParameter, SeriesType, Time,
} from 'lightweight-charts';
import type { OHLCV } from '../../lib/bars';
import {
  buyLabel, closeLabel, logicalForTime, settledLabel, withAlpha, type ChartPalette, type ChartTrade,
} from '../../lib/chartData';

type Target = Parameters<IPrimitivePaneRenderer['draw']>[0];
type Ctx = CanvasRenderingContext2D;

/** Screen positions of one trade (media pixels); null where it is off the time scale. */
interface Placed {
  t: ChartTrade;
  xEntry: number | null;
  xEnd: number | null;
  yPtb: number | null;
  /** The call candle's low (UP) or high (DOWN), where the entry tag points. */
  yAnchor: number | null;
}

interface Rect { x: number; y: number; w: number; h: number }

const FONT = '700 12px Inter, ui-sans-serif, system-ui, sans-serif';
const PAD_X = 7;
const TAG_H = 22;
const GAP = 4;
const POINTER = 6;
const WHITE = '#ffffff';
const DARK = '#0b0614';

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w + GAP && b.x < a.x + a.w + GAP && a.y < b.y + b.h + GAP && b.y < a.y + a.h + GAP;

function roundRect(ctx: Ctx, r: Rect, radius: number): void {
  const { x, y, w, h } = r;
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

interface TagStyle { fill: string; stroke: string; ink: string }

/**
 * A pill tag centred on x, pointing at (x, y): above y when `above` (pointer under the pill),
 * below it otherwise. A tag that would overlap one already drawn (`taken`) moves further away from
 * y, with a thin stem back to the point. Kept inside the pane.
 */
function tag(ctx: Ctx, text: string, x: number, y: number, above: boolean, s: TagStyle, pane: { width: number; height: number }, taken: Rect[]): void {
  ctx.font = FONT;
  const w = ctx.measureText(text).width + PAD_X * 2;
  const left = Math.min(Math.max(2, x - w / 2), pane.width - w - 2);
  const r: Rect = { x: left, y: above ? y - POINTER - TAG_H : y + POINTER, w, h: TAG_H };
  for (let i = 0; i < 12 && taken.some((o) => overlaps(r, o)); i++) r.y += above ? -(TAG_H + GAP) : TAG_H + GAP;
  r.y = Math.min(Math.max(2, r.y), pane.height - TAG_H - 2);
  taken.push(r);

  ctx.save();
  const px = Math.min(Math.max(r.x + 8, x), r.x + w - 8);
  const edge = above ? r.y + TAG_H : r.y;
  // Stem from the pill to the point (only visible when the pill was pushed away).
  ctx.strokeStyle = s.fill;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(px, edge);
  ctx.lineTo(px, y);
  ctx.stroke();
  ctx.shadowColor = withAlpha(s.fill.startsWith('#') ? s.fill : DARK, 0.45);
  ctx.shadowBlur = 10;
  ctx.fillStyle = s.fill;
  roundRect(ctx, r, 6);
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.beginPath();
  ctx.moveTo(px - POINTER, edge);
  ctx.lineTo(px + POINTER, edge);
  ctx.lineTo(px, above ? edge + POINTER : edge - POINTER);
  ctx.closePath();
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = s.stroke;
  roundRect(ctx, r, 6);
  ctx.stroke();
  ctx.fillStyle = s.ink;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, r.x + PAD_X, r.y + TAG_H / 2 + 0.5);
  ctx.restore();
}

/**
 * Series primitive: each call drawn as a trade, like a trading chart's buy/sell labels.
 * An open call: behind the candles, a tinted zone on the winning side of the price to beat from the
 * call to the window's close; on top, a "BUY UP 62¢" tag pointing at the call candle and a
 * "CLOSE 12:25 AM" tag at the close. A settled call: one tag on its candle, "UP 62¢ · WON +61%" or
 * "DOWN 52¢ · LOST", filled in the result's colour. Tags never overlap (the newest is placed
 * first, nearest its candle). The close is usually in the future, so x comes from logical (bar
 * index) coordinates, which extrapolate past the last bar.
 */
export class TradeTags implements ISeriesPrimitive<Time> {
  private chart: IChartApiBase<Time> | null = null;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdate: (() => void) | null = null;
  private trades: readonly ChartTrade[] = [];
  private bars: readonly OHLCV[] = [];
  private intervalSec = 60;
  private placed: Placed[] = [];

  constructor(private palette: Pick<ChartPalette, 'up' | 'down' | 'muted' | 'text'>) {}

  private readonly zoneView: IPrimitivePaneView = {
    zOrder: (): PrimitivePaneViewZOrder => 'bottom',
    renderer: (): IPrimitivePaneRenderer => ({ draw: (t) => this.drawZones(t) }),
  };

  private readonly tagView: IPrimitivePaneView = {
    zOrder: (): PrimitivePaneViewZOrder => 'top',
    renderer: (): IPrimitivePaneRenderer => ({ draw: (t) => this.drawTags(t) }),
  };

  set(trades: readonly ChartTrade[], bars: readonly OHLCV[], intervalSec: number, palette?: TradeTags['palette']): void {
    this.trades = trades;
    this.bars = bars;
    this.intervalSec = intervalSec;
    if (palette) this.palette = palette;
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
    const x = (t: number): number | null => {
      const l = logicalForTime(this.bars, t, this.intervalSec);
      return l === null ? null : ts.logicalToCoordinate(l as Logical);
    };
    this.placed = this.trades.map((t) => {
      const candleT = Math.floor(t.entrySec / this.intervalSec) * this.intervalSec;
      const bar = this.bars.find((b) => b.t === candleT);
      const anchor = bar ? (t.direction === 'UP' ? bar.l : bar.h) : t.priceToBeat;
      return {
        t,
        xEntry: x(candleT),
        xEnd: x(t.endSec),
        yPtb: series.priceToCoordinate(t.priceToBeat),
        yAnchor: series.priceToCoordinate(anchor),
      };
    });
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [this.zoneView, this.tagView];
  }

  private color(t: ChartTrade): string {
    return t.direction === 'UP' ? this.palette.up : this.palette.down;
  }

  private drawZones(target: Target): void {
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      for (const p of this.placed) {
        if (p.t.outcome !== null || p.xEntry === null || p.xEnd === null || p.yPtb === null) continue;
        const c = this.color(p.t);
        const x0 = p.xEntry;
        const x1 = Math.max(p.xEnd, x0 + 2);
        const up = p.t.direction === 'UP';
        // The winning side of the price to beat, fading away from the line.
        const g = ctx.createLinearGradient(0, p.yPtb, 0, up ? 0 : mediaSize.height);
        g.addColorStop(0, withAlpha(c, 0.24));
        g.addColorStop(1, withAlpha(c, 0));
        ctx.fillStyle = g;
        ctx.fillRect(x0, up ? 0 : p.yPtb, x1 - x0, up ? p.yPtb : mediaSize.height - p.yPtb);
        ctx.strokeStyle = c;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x0, p.yPtb);
        ctx.lineTo(x1, p.yPtb);
        ctx.stroke();
      }
    });
  }

  private drawTags(target: Target): void {
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const taken: Rect[] = [];
      const pane = { width: mediaSize.width, height: mediaSize.height };
      // Newest first: it gets the spot nearest its candle.
      for (const p of [...this.placed].reverse()) {
        const c = this.color(p.t);
        const up = p.t.direction === 'UP';
        const o = p.t.outcome;
        if (p.xEntry !== null && p.yAnchor !== null) {
          // UP: under the candle, pointing up at its low; DOWN: above it, pointing down at its high.
          const y = up ? p.yAnchor + 3 : p.yAnchor - 3;
          if (o === null) {
            tag(ctx, buyLabel(p.t), p.xEntry, y, !up, { fill: c, stroke: withAlpha(WHITE, 0.85), ink: WHITE }, pane, taken);
          } else {
            const fill = o === 'WIN' ? this.palette.up : o === 'LOSS' ? this.palette.down : this.palette.muted;
            tag(ctx, settledLabel(p.t), p.xEntry, y, !up, { fill, stroke: withAlpha(WHITE, 0.6), ink: WHITE }, pane, taken);
          }
        }
        if (o === null && p.xEnd !== null && p.yPtb !== null) {
          // On the winning side of the line, at the close.
          tag(ctx, closeLabel(p.t), p.xEnd, up ? p.yPtb - 2 : p.yPtb + 2, up,
            { fill: withAlpha(DARK, 0.92), stroke: c, ink: this.palette.text }, pane, taken);
        }
      }
    });
  }
}
