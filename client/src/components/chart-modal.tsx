import { useEffect, useRef } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { TrendingUp, TrendingDown, Activity, BarChart3, Target, Zap } from "lucide-react";
import type { KlineData, SignalColor } from "@shared/schema";

declare global {
  interface Window {
    LightweightCharts: typeof import("lightweight-charts");
  }
}

function SignalBadgeLarge({ color, reasons }: { color: SignalColor; reasons: string[] }) {
  const variants: Record<string, { bg: string; text: string; label: string; glow: string }> = {
    GRAY: { bg: "bg-muted", text: "text-muted-foreground", label: "No Signal", glow: "" },
    GREEN: { bg: "bg-emerald-500/20", text: "text-emerald-400", label: "Ready", glow: "shadow-emerald-500/20" },
    YELLOW: { bg: "bg-yellow-500/20", text: "text-yellow-400", label: "Confirm", glow: "shadow-yellow-500/20" },
    RED: { bg: "bg-red-500/20", text: "text-red-400", label: "Overheat", glow: "shadow-red-500/20" },
  };

  const v = variants[color] || variants.GRAY;

  return (
    <div className="space-y-2">
      <Badge className={`${v.bg} ${v.text} border-0 font-medium text-sm px-3 py-1.5 shadow-lg ${v.glow}`}>
        <span className={`w-2.5 h-2.5 rounded-full mr-2 animate-pulse ${color === "GRAY" ? "bg-muted-foreground" : color === "GREEN" ? "bg-emerald-400" : color === "YELLOW" ? "bg-yellow-400" : "bg-red-400"}`} />
        {v.label}
      </Badge>
      {reasons.length > 0 && (
        <div className="text-xs text-muted-foreground space-y-0.5 max-h-20 overflow-y-auto">
          {reasons.slice(0, 3).map((reason, i) => (
            <div key={i} className="flex items-start gap-1">
              <span className="text-primary">•</span>
              <span className="line-clamp-1">{reason}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function MetricCard({ label, value, suffix = "", positive, icon: Icon }: { 
  label: string; 
  value: string | number; 
  suffix?: string; 
  positive?: boolean;
  icon?: React.ComponentType<{ className?: string }>;
}) {
  return (
    <div className="p-2 sm:p-3 bg-gradient-to-br from-muted/50 to-muted/30 rounded-lg border border-border/50">
      <div className="flex items-center gap-1.5 mb-1">
        {Icon && <Icon className="w-3 h-3 text-muted-foreground" />}
        <span className="text-[10px] sm:text-xs text-muted-foreground">{label}</span>
      </div>
      <div className={`font-mono text-xs sm:text-sm font-medium ${positive !== undefined ? (positive ? "text-emerald-400" : "text-red-400") : "text-foreground"}`}>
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
        height: Math.min(400, window.innerHeight * 0.4),
        layout: {
          background: { type: window.LightweightCharts.ColorType.Solid, color: "transparent" },
          textColor: "hsl(215, 15%, 55%)",
          fontFamily: "'SF Mono', 'Monaco', 'Inconsolata', monospace",
        },
        grid: {
          vertLines: { color: "hsl(220, 15%, 12%)" },
          horzLines: { color: "hsl(220, 15%, 12%)" },
        },
        crosshair: {
          mode: window.LightweightCharts.CrosshairMode.Normal,
          vertLine: {
            color: "hsl(220, 60%, 50%)",
            labelBackgroundColor: "hsl(220, 60%, 40%)",
          },
          horzLine: {
            color: "hsl(220, 60%, 50%)",
            labelBackgroundColor: "hsl(220, 60%, 40%)",
          },
        },
        rightPriceScale: {
          borderColor: "hsl(220, 15%, 15%)",
        },
        timeScale: {
          borderColor: "hsl(220, 15%, 15%)",
          timeVisible: true,
          secondsVisible: false,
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
        scaleMargins: { top: 0.85, bottom: 0 },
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
        color: k.close >= k.open ? "rgba(34, 197, 94, 0.4)" : "rgba(239, 68, 68, 0.4)",
      }));

      candleSeries.setData(candleData);
      volumeSeries.setData(volumeData);

      chart.timeScale().fitContent();

      const handleResize = () => {
        if (chartContainerRef.current) {
          chart.applyOptions({ 
            width: chartContainerRef.current.clientWidth,
            height: Math.min(400, window.innerHeight * 0.4),
          });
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
      <DialogContent className="max-w-4xl w-[95vw] max-h-[95vh] overflow-y-auto p-3 sm:p-6">
        <DialogHeader className="pb-2">
          <DialogTitle className="flex items-center gap-2 sm:gap-3">
            <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-lg bg-gradient-to-br from-primary/20 to-primary/5 flex items-center justify-center border border-primary/20">
              <span className="text-xs sm:text-sm font-mono font-bold text-primary">
                {symbol?.replace("USDT", "").slice(0, 4)}
              </span>
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-base sm:text-lg">{symbol}</span>
                <Badge variant="outline" className="font-normal text-[10px] sm:text-xs">30m</Badge>
              </div>
              {data && (
                <div className="flex items-center gap-2 text-xs sm:text-sm font-normal">
                  <span className="font-mono">${parseFloat(data.lastPrice).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 6 })}</span>
                  <span className={`flex items-center gap-1 ${isPositive ? "text-emerald-400" : "text-red-400"}`}>
                    {isPositive ? <TrendingUp className="w-3 h-3 sm:w-4 sm:h-4" /> : <TrendingDown className="w-3 h-3 sm:w-4 sm:h-4" />}
                    {isPositive ? "+" : ""}{changePercent.toFixed(2)}%
                  </span>
                </div>
              )}
            </div>
          </DialogTitle>
          <DialogDescription className="sr-only">
            Chart and indicators for {symbol}
          </DialogDescription>
        </DialogHeader>

        {isLoading ? (
          <div className="space-y-4">
            <Skeleton className="h-[200px] sm:h-[300px] md:h-[400px] w-full rounded-lg" />
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {Array.from({ length: 8 }).map((_, i) => (
                <Skeleton key={i} className="h-14 sm:h-16 rounded-lg" />
              ))}
            </div>
          </div>
        ) : data ? (
          <div className="space-y-4">
            <Card className="border-border/50 bg-gradient-to-b from-card to-background overflow-hidden">
              <CardContent className="p-2 sm:p-4">
                <div ref={chartContainerRef} className="w-full" data-testid="chart-container" />
              </CardContent>
            </Card>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
              <Card className="bg-gradient-to-br from-card to-background border-border/50">
                <CardContent className="p-3 sm:p-4 space-y-3">
                  <div className="flex items-center gap-2 text-xs sm:text-sm font-medium">
                    <Zap className="w-4 h-4 text-yellow-400" />
                    Signal Status
                  </div>
                  <SignalBadgeLarge color={data.signal.color} reasons={data.signal.reasons} />
                </CardContent>
              </Card>

              <Card className="bg-gradient-to-br from-card to-background border-border/50">
                <CardContent className="p-3 sm:p-4 space-y-3">
                  <div className="flex items-center gap-2 text-xs sm:text-sm font-medium">
                    <BarChart3 className="w-4 h-4 text-primary" />
                    Key Indicators
                  </div>
                  {data.indicators ? (
                    <div className="grid grid-cols-2 gap-1.5 sm:gap-2">
                      <MetricCard label="RSI(14)" value={data.indicators.rsi.toFixed(1)} icon={Activity} />
                      <MetricCard 
                        label="EMA20 Dist" 
                        value={(data.indicators.priceDistance * 100).toFixed(2)} 
                        suffix="%" 
                        positive={data.indicators.priceDistance >= 0}
                        icon={Target}
                      />
                      <MetricCard label="EMA5" value={data.indicators.ema5.toFixed(4)} />
                      <MetricCard label="EMA10" value={data.indicators.ema10.toFixed(4)} />
                    </div>
                  ) : (
                    <div className="text-xs sm:text-sm text-muted-foreground">
                      Insufficient data for indicators
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>

            {data.indicators && (
              <Card className="bg-gradient-to-br from-card to-background border-border/50">
                <CardContent className="p-3 sm:p-4">
                  <div className="flex items-center gap-2 text-xs sm:text-sm font-medium mb-3">
                    <BarChart3 className="w-4 h-4 text-muted-foreground" />
                    Extended Metrics
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 sm:gap-2">
                    <MetricCard label="EMA20" value={data.indicators.ema20.toFixed(4)} />
                    <MetricCard 
                      label="Last Candle" 
                      value={data.indicators.lastKlineChangePercent.toFixed(2)} 
                      suffix="%" 
                      positive={data.indicators.lastKlineChangePercent >= 0}
                    />
                    <MetricCard label="Amp Recent" value={(data.indicators.avgAmpRecent * 100).toFixed(2)} suffix="%" />
                    <MetricCard label="Amp Prev" value={(data.indicators.avgAmpPrev * 100).toFixed(2)} suffix="%" />
                    <MetricCard label="Vol Now" value={(data.indicators.volNow / 1e6).toFixed(1)} suffix="M" />
                    <MetricCard label="Vol Avg" value={(data.indicators.volAvg / 1e6).toFixed(1)} suffix="M" />
                    <MetricCard 
                      label="Vol Ratio" 
                      value={(data.indicators.volNow / data.indicators.volAvg).toFixed(2)} 
                      suffix="x"
                      positive={data.indicators.volNow > data.indicators.volAvg}
                    />
                    <MetricCard label="Range" value={(data.indicators.rangeRecent * 100).toFixed(2)} suffix="%" />
                  </div>
                </CardContent>
              </Card>
            )}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
            <Activity className="w-8 h-8 mb-2 animate-pulse" />
            <p>Failed to load chart data</p>
            <p className="text-xs">Please try again</p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
