import { useEffect, useRef } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { TrendingUp, TrendingDown, Activity, BarChart3 } from "lucide-react";
import type { KlineData, SignalColor } from "@shared/schema";

declare global {
  interface Window {
    LightweightCharts: typeof import("lightweight-charts");
  }
}

function SignalBadgeLarge({ color, reasons }: { color: SignalColor; reasons: string[] }) {
  const variants: Record<string, { bg: string; text: string; label: string }> = {
    GRAY: { bg: "bg-muted", text: "text-muted-foreground", label: "No Signal" },
    GREEN: { bg: "bg-emerald-500/20", text: "text-emerald-400", label: "Ready" },
    YELLOW: { bg: "bg-yellow-500/20", text: "text-yellow-400", label: "Confirm" },
    RED: { bg: "bg-red-500/20", text: "text-red-400", label: "Overheat" },
  };

  const v = variants[color] || variants.GRAY;

  return (
    <div className="space-y-2">
      <Badge className={`${v.bg} ${v.text} border-0 font-medium text-sm px-3 py-1`}>
        <span className={`w-2.5 h-2.5 rounded-full mr-2 ${color === "GRAY" ? "bg-muted-foreground" : color === "GREEN" ? "bg-emerald-400" : color === "YELLOW" ? "bg-yellow-400" : "bg-red-400"}`} />
        {v.label}
      </Badge>
      {reasons.length > 0 && (
        <div className="text-xs text-muted-foreground space-y-0.5">
          {reasons.map((reason, i) => (
            <div key={i} className="flex items-start gap-1">
              <span className="text-primary">-</span>
              <span>{reason}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function MetricCard({ label, value, suffix = "", positive }: { label: string; value: string | number; suffix?: string; positive?: boolean }) {
  return (
    <div className="p-2 bg-muted/30 rounded-md">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`font-mono text-sm font-medium ${positive !== undefined ? (positive ? "text-emerald-400" : "text-red-400") : ""}`}>
        {value}{suffix}
      </div>
    </div>
  );
}

export function ChartModal({ symbol, data, isLoading, onClose }: {
  symbol: string | null;
  data: KlineData | undefined;
  isLoading: boolean;
  onClose: () => void;
}) {
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<ReturnType<typeof window.LightweightCharts.createChart> | null>(null);

  useEffect(() => {
    if (!symbol || !data || !chartContainerRef.current) return;

    const loadChart = () => {
      if (!window.LightweightCharts || !chartContainerRef.current) return;

      if (chartRef.current) {
        chartRef.current.remove();
      }

      const chart = window.LightweightCharts.createChart(chartContainerRef.current, {
        width: chartContainerRef.current.clientWidth,
        height: 400,
        layout: {
          background: { type: window.LightweightCharts.ColorType.Solid, color: "transparent" },
          textColor: "hsl(215, 15%, 55%)",
        },
        grid: {
          vertLines: { color: "hsl(220, 15%, 15%)" },
          horzLines: { color: "hsl(220, 15%, 15%)" },
        },
        crosshair: {
          mode: window.LightweightCharts.CrosshairMode.Normal,
        },
        rightPriceScale: {
          borderColor: "hsl(220, 15%, 18%)",
        },
        timeScale: {
          borderColor: "hsl(220, 15%, 18%)",
          timeVisible: true,
        },
      });

      chartRef.current = chart;

      const candleSeries = chart.addCandlestickSeries({
        upColor: "#22c55e",
        downColor: "#ef4444",
        borderUpColor: "#22c55e",
        borderDownColor: "#ef4444",
        wickUpColor: "#22c55e",
        wickDownColor: "#ef4444",
      });

      const volumeSeries = chart.addHistogramSeries({
        color: "#6366f1",
        priceFormat: { type: "volume" },
        priceScaleId: "",
      });

      chart.priceScale("").applyOptions({
        scaleMargins: { top: 0.8, bottom: 0 },
      });

      const candleData = data.klines.map((k) => ({
        time: (k.openTime / 1000) as import("lightweight-charts").Time,
        open: k.open,
        high: k.high,
        low: k.low,
        close: k.close,
      }));

      const volumeData = data.klines.map((k) => ({
        time: (k.openTime / 1000) as import("lightweight-charts").Time,
        value: k.volume,
        color: k.close >= k.open ? "rgba(34, 197, 94, 0.5)" : "rgba(239, 68, 68, 0.5)",
      }));

      candleSeries.setData(candleData);
      volumeSeries.setData(volumeData);

      chart.timeScale().fitContent();

      const handleResize = () => {
        if (chartContainerRef.current) {
          chart.applyOptions({ width: chartContainerRef.current.clientWidth });
        }
      };

      window.addEventListener("resize", handleResize);

      return () => {
        window.removeEventListener("resize", handleResize);
        chart.remove();
        chartRef.current = null;
      };
    };

    if (window.LightweightCharts) {
      loadChart();
    } else {
      const script = document.createElement("script");
      script.src = "https://unpkg.com/lightweight-charts@4.1.0/dist/lightweight-charts.standalone.production.js";
      script.onload = loadChart;
      document.head.appendChild(script);
    }
  }, [symbol, data]);

  const changePercent = data ? parseFloat(data.priceChangePercent) : 0;
  const isPositive = changePercent >= 0;

  return (
    <Dialog open={!!symbol} onOpenChange={() => onClose()}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-md bg-muted flex items-center justify-center">
              <span className="text-sm font-mono font-bold">
                {symbol?.replace("USDT", "").slice(0, 4)}
              </span>
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span>{symbol}</span>
                <Badge variant="outline" className="font-normal text-xs">30m</Badge>
              </div>
              {data && (
                <div className="flex items-center gap-2 text-sm font-normal">
                  <span className="font-mono">${parseFloat(data.lastPrice).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 6 })}</span>
                  <span className={`flex items-center gap-1 ${isPositive ? "text-emerald-400" : "text-red-400"}`}>
                    {isPositive ? <TrendingUp className="w-4 h-4" /> : <TrendingDown className="w-4 h-4" />}
                    {isPositive ? "+" : ""}{changePercent.toFixed(2)}%
                  </span>
                </div>
              )}
            </div>
          </DialogTitle>
        </DialogHeader>

        {isLoading ? (
          <div className="space-y-4">
            <Skeleton className="h-[400px] w-full" />
            <div className="grid grid-cols-4 gap-2">
              {Array.from({ length: 8 }).map((_, i) => (
                <Skeleton key={i} className="h-16" />
              ))}
            </div>
          </div>
        ) : data ? (
          <div className="space-y-4">
            <Card className="border-border">
              <CardContent className="p-4">
                <div ref={chartContainerRef} className="w-full" data-testid="chart-container" />
              </CardContent>
            </Card>

            <div className="grid grid-cols-2 gap-4">
              <Card>
                <CardContent className="p-4 space-y-3">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <Activity className="w-4 h-4 text-primary" />
                    Signal Status
                  </div>
                  <SignalBadgeLarge color={data.signal.color} reasons={data.signal.reasons} />
                </CardContent>
              </Card>

              <Card>
                <CardContent className="p-4 space-y-3">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <BarChart3 className="w-4 h-4 text-primary" />
                    Indicators
                  </div>
                  {data.indicators ? (
                    <div className="grid grid-cols-2 gap-2">
                      <MetricCard label="RSI(14)" value={data.indicators.rsi.toFixed(2)} />
                      <MetricCard 
                        label="EMA20 Distance" 
                        value={(data.indicators.priceDistance * 100).toFixed(2)} 
                        suffix="%" 
                        positive={data.indicators.priceDistance >= 0}
                      />
                      <MetricCard label="EMA5" value={data.indicators.ema5.toFixed(4)} />
                      <MetricCard label="EMA10" value={data.indicators.ema10.toFixed(4)} />
                      <MetricCard label="EMA20" value={data.indicators.ema20.toFixed(4)} />
                      <MetricCard 
                        label="Last Candle" 
                        value={data.indicators.lastKlineChangePercent.toFixed(2)} 
                        suffix="%" 
                        positive={data.indicators.lastKlineChangePercent >= 0}
                      />
                      <MetricCard label="Avg Amp Recent" value={(data.indicators.avgAmpRecent * 100).toFixed(3)} suffix="%" />
                      <MetricCard label="Avg Amp Prev" value={(data.indicators.avgAmpPrev * 100).toFixed(3)} suffix="%" />
                      <MetricCard label="Vol Now" value={data.indicators.volNow.toLocaleString()} />
                      <MetricCard label="Vol Avg" value={data.indicators.volAvg.toLocaleString()} />
                    </div>
                  ) : (
                    <div className="text-sm text-muted-foreground">
                      Insufficient data for indicator calculation
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
            <Activity className="w-8 h-8 mb-2" />
            <p>Failed to load chart data</p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
