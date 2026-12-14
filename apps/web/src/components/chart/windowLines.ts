import type { Bar, MarketWindow } from '@dexup/core';
import type {
  IChartApiBase, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, Logical, PrimitivePaneViewZOrder,
  SeriesAttachedParameter, Time,
} from 'lightweight-charts';
import { CHART_COLORS, logicalForTime } from '../../lib/chartData';

type Target = Parameters<IPrimitivePaneRenderer['draw']>[0];

interface Xs { start: number | null; end: number | null }

/**
 * Series primitive: vertical dashed lines at the window's start and close, with the window lightly
 * shaded, drawn behind the candles. The close line usually sits in the future, so positions come
 * from logical (bar index) coordinates, which extrapolate past the last bar.
 */
export class WindowLines implements ISeriesPrimitive<Time> {
  private chart: IChartApiBase<Time> | null = null;
  private requestUpdate: (() => void) | null = null;
  private window: MarketWindow | null = null;
  private bars: readonly Bar[] = [];
  private intervalSec = 60;
  private xs: Xs = { start: null, end: null };

  private readonly view: IPrimitivePaneView = {
    zOrder: (): PrimitivePaneViewZOrder => 'bottom',
    renderer: (): IPrimitivePaneRenderer => ({ draw: (t) => this.draw(t) }),
  };

  set(window: MarketWindow | null, bars: readonly Bar[], intervalSec: number): void {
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
      if (start !== null && end !== null) {
        ctx.fillStyle = 'rgba(139, 92, 246, 0.06)';
        ctx.fillRect(Math.round(start * hr), 0, Math.max(0, Math.round((end - start) * hr)), h);
      }
      ctx.save();
      ctx.strokeStyle = 'rgba(167, 139, 250, 0.55)';
      ctx.lineWidth = Math.max(1, Math.floor(hr));
      ctx.setLineDash([4 * hr, 4 * hr]);
      ctx.font = `${Math.round(11 * vr)}px ui-sans-serif, system-ui, sans-serif`;
      ctx.fillStyle = CHART_COLORS.muted;
      for (const [x, label] of [[start, 'window start'], [end, 'close']] as const) {
        if (x === null) continue;
        const px = Math.round(x * hr) + 0.5;
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, h);
        ctx.stroke();
        ctx.fillText(label, px + 4 * hr, 14 * vr);
      }
      ctx.restore();
    });
  }
}
