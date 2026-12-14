import type { MarketWindow } from '@dexup/core';
import type { OHLCV } from '../../lib/bars';
import type {
  IChartApiBase, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, Logical, PrimitivePaneViewZOrder,
  SeriesAttachedParameter, Time,
} from 'lightweight-charts';
import { logicalForTime, withAlpha, type ChartPalette } from '../../lib/chartData';

type Target = Parameters<IPrimitivePaneRenderer['draw']>[0];

interface Xs { start: number | null; end: number | null }

/**
 * Series primitive: vertical dashed lines at the window's start and close, drawn behind the
 * candles. The close line usually sits in the future, so positions come from logical (bar index)
 * coordinates, which extrapolate past the last bar.
 */
export class WindowLines implements ISeriesPrimitive<Time> {
  private chart: IChartApiBase<Time> | null = null;
  private requestUpdate: (() => void) | null = null;
  private window: MarketWindow | null = null;
  private bars: readonly OHLCV[] = [];
  private intervalSec = 60;
  private xs: Xs = { start: null, end: null };

  constructor(private readonly palette: Pick<ChartPalette, 'up' | 'muted'>) {}

  private readonly view: IPrimitivePaneView = {
    zOrder: (): PrimitivePaneViewZOrder => 'bottom',
    renderer: (): IPrimitivePaneRenderer => ({ draw: (t) => this.draw(t) }),
  };

  set(window: MarketWindow | null, bars: readonly OHLCV[], intervalSec: number): void {
    this.window = window;
    this.bars = bars;
    this.intervalSec = intervalSec;
    this.requestUpdate?.();
  }

  attached(p: SeriesAttachedParameter<Time>): void {
    this.chart = p.chart;
    this.requestUpdate = p.requestUpdate;
  }

  detached(): void {
    this.chart = null;
    this.requestUpdate = null;
  }

  updateAllViews(): void {
    const ts = this.chart?.timeScale();
    const w = this.window;
    if (!ts || !w) {
      this.xs = { start: null, end: null };
      return;
    }
    const at = (t: number): number | null => {
      const l = logicalForTime(this.bars, t, this.intervalSec);
      return l === null ? null : ts.logicalToCoordinate(l as Logical);
    };
    this.xs = { start: at(w.start), end: at(w.end) };
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [this.view];
  }

  private draw(target: Target): void {
    const { start, end } = this.xs;
    if (start === null && end === null) return;
    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr, bitmapSize }) => {
      const h = bitmapSize.height;
      ctx.save();
      ctx.strokeStyle = withAlpha(this.palette.up, 0.5);
      ctx.lineWidth = Math.max(1, Math.floor(hr));
      ctx.setLineDash([4 * hr, 4 * hr]);
      ctx.font = `${Math.round(11 * vr)}px ui-sans-serif, system-ui, sans-serif`;
      ctx.fillStyle = this.palette.muted;
      // Staggered labels: a 5m window is only five 1m candles wide.
      for (const [x, label, row] of [[start, 'window start', 1], [end, 'close', 2]] as const) {
        if (x === null) continue;
        const px = Math.round(x * hr) + 0.5;
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, h);
        ctx.stroke();
        // Right of the line, or left of it when that would run off the pane.
        const tw = ctx.measureText(label).width;
        const lx = px + 4 * hr + tw > bitmapSize.width ? px - 4 * hr - tw : px + 4 * hr;
        ctx.fillText(label, lx, 14 * row * vr);
      }
      ctx.restore();
    });
  }
}
