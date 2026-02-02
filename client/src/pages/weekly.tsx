import { useState, useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TrendingUp, TrendingDown, DollarSign, Percent, Calendar, Trophy, Skull, Activity } from "lucide-react";
import type { WeeklySummary, Trade } from "@shared/schema";

declare global {
  interface Window {
    LightweightCharts: {
      createChart: (container: HTMLElement, options: unknown) => {
        remove: () => void;
        applyOptions: (options: { width: number }) => void;
        addLineSeries: (options: unknown) => {
          setData: (data: { time: number; value: number }[]) => void;
        };
        timeScale: () => { fitContent: () => void };
      };
      ColorType: { Solid: string };
    };
  }
}

export default function Weekly() {
  const [selectedWeek, setSelectedWeek] = useState<string>("");

  const { data: weeks } = useQuery<{ weekStart: string; weekEnd: string }[]>({
    queryKey: ["/api/paper/weeks"],
  });

  useEffect(() => {
    if (weeks && weeks.length > 0 && !selectedWeek) {
      setSelectedWeek(`${weeks[0].weekStart}|${weeks[0].weekEnd}`);
    }
  }, [weeks, selectedWeek]);

  const [weekStart, weekEnd] = selectedWeek ? selectedWeek.split("|") : ["", ""];

  const { data: summary, isLoading } = useQuery<WeeklySummary>({
    queryKey: ["/api/paper/weekly", { weekStart, weekEnd }],
    enabled: !!weekStart && !!weekEnd,
  });

  return (
    <div className="p-4 max-w-7xl mx-auto">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-3">
          <Calendar className="w-6 h-6 text-primary" />
          <h1 className="text-2xl font-bold">Daily Performance</h1>
        </div>
        <Select value={selectedWeek} onValueChange={setSelectedWeek}>
          <SelectTrigger className="w-[200px]" data-testid="select-week">
            <SelectValue placeholder="Select week" />
          </SelectTrigger>
          <SelectContent>
            {weeks?.map((w, i) => (
              <SelectItem key={i} value={`${w.weekStart}|${w.weekEnd}`}>
                {w.weekStart} to {w.weekEnd}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {isLoading ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {[...Array(4)].map((_, i) => (
              <Skeleton key={i} className="h-24" />
            ))}
          </div>
          <Skeleton className="h-[300px]" />
        </div>
      ) : summary ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <StatCard
              title="Day Return"
              value={`${summary.weekReturnPct >= 0 ? "+" : ""}${summary.weekReturnPct.toFixed(2)}%`}
              icon={summary.weekReturnPct >= 0 ? TrendingUp : TrendingDown}
              color={summary.weekReturnPct >= 0 ? "emerald" : "red"}
              isLive
            />
            <StatCard
              title="Realized P&L"
              value={`$${summary.realizedPnl.toFixed(2)}`}
              icon={DollarSign}
              color={summary.realizedPnl >= 0 ? "emerald" : "red"}
              isLive
            />
            <StatCard
              title="Win Rate"
              value={`${(summary.winRate * 100).toFixed(1)}%`}
              icon={Percent}
              color="blue"
            />
            <StatCard
              title="Profit Factor"
              value={summary.profitFactor === Infinity ? "∞" : summary.profitFactor.toFixed(2)}
              icon={Activity}
              color="purple"
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle className="text-sm">Equity Curve</CardTitle>
              </CardHeader>
              <CardContent>
                <EquityCurveChart data={summary.equityCurve} />
              </CardContent>
            </Card>

            <div className="space-y-4">
              <Card>
                <CardHeader>
                  <CardTitle className="text-sm flex items-center gap-2">
                    <Trophy className="w-4 h-4 text-emerald-400" />
                    Top Winners
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {summary.topWinners.length === 0 ? (
                    <div className="text-muted-foreground text-sm text-center py-4">No winners this week</div>
                  ) : (
                    <div className="space-y-2">
                      {summary.topWinners.map((w, i) => (
                        <div key={i} className="flex justify-between items-center">
                          <span className="font-medium">{w.symbol.replace("USDT", "")}</span>
                          <span className="font-mono text-emerald-400">+${w.pnl.toFixed(2)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-sm flex items-center gap-2">
                    <Skull className="w-4 h-4 text-red-400" />
                    Top Losers
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {summary.topLosers.length === 0 ? (
                    <div className="text-muted-foreground text-sm text-center py-4">No losers this week</div>
                  ) : (
                    <div className="space-y-2">
                      {summary.topLosers.map((w, i) => (
                        <div key={i} className="flex justify-between items-center">
                          <span className="font-medium">{w.symbol.replace("USDT", "")}</span>
                          <span className="font-mono text-red-400">${w.pnl.toFixed(2)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-sm">
                Trades ({summary.trades.length})
              </CardTitle>
            </CardHeader>
            <CardContent>
              {summary.trades.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground">
                  No trades this week
                </div>
              ) : (
                <ScrollArea className="h-[300px]">
                  <div className="space-y-2">
                    {summary.trades.map((trade) => (
                      <TradeRow key={trade.id} trade={trade} />
                    ))}
                  </div>
                </ScrollArea>
              )}
            </CardContent>
          </Card>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="p-3 bg-muted rounded-md">
              <div className="text-xs text-muted-foreground">Trades</div>
              <div className="text-lg font-mono">{summary.tradesCount}</div>
            </div>
            <div className="p-3 bg-muted rounded-md">
              <div className="text-xs text-muted-foreground">Avg Win</div>
              <div className="text-lg font-mono text-emerald-400">${summary.avgWin.toFixed(2)}</div>
            </div>
            <div className="p-3 bg-muted rounded-md">
              <div className="text-xs text-muted-foreground">Avg Loss</div>
              <div className="text-lg font-mono text-red-400">-${summary.avgLoss.toFixed(2)}</div>
            </div>
            <div className="p-3 bg-muted rounded-md">
              <div className="text-xs text-muted-foreground">Total Fees</div>
              <div className="text-lg font-mono">${summary.fees.toFixed(2)}</div>
            </div>
          </div>
        </div>
      ) : (
        <div className="text-center py-12 text-muted-foreground">
          Select a week to view performance
        </div>
      )}
    </div>
  );
}

function StatCard({
  title,
  value,
  icon: Icon,
  color,
  isLive = false,
}: {
  title: string;
  value: string;
  icon: React.ElementType;
  color: "emerald" | "red" | "blue" | "purple";
  isLive?: boolean;
}) {
  const colors = {
    emerald: "text-emerald-400 bg-emerald-500/20",
    red: "text-red-400 bg-red-500/20",
    blue: "text-blue-400 bg-blue-500/20",
    purple: "text-purple-400 bg-purple-500/20",
  };

  const heartbeatClass = isLive ? (color === "emerald" ? "heartbeat-profit" : color === "red" ? "heartbeat-loss" : "") : "";

  return (
    <Card>
      <CardContent className="pt-4">
        <div className="flex items-center gap-3">
          <div className={`p-2 rounded-md ${colors[color]}`}>
            <Icon className="w-5 h-5" />
          </div>
          <div>
            <div className="text-xs text-muted-foreground">{title}</div>
            <div className={`text-xl font-mono font-bold ${color === "emerald" ? "text-emerald-400" : color === "red" ? "text-red-400" : ""} ${heartbeatClass}`}>
              {value}
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function EquityCurveChart({ data }: { data: { t: number; equity: number }[] }) {
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<ReturnType<typeof window.LightweightCharts.createChart> | null>(null);

  useEffect(() => {
    if (!chartContainerRef.current || !window.LightweightCharts || data.length === 0) return;

    if (chartRef.current) {
      chartRef.current.remove();
    }

    const chart = window.LightweightCharts.createChart(chartContainerRef.current, {
      width: chartContainerRef.current.clientWidth,
      height: 250,
      layout: {
        background: { type: window.LightweightCharts.ColorType.Solid, color: "transparent" },
        textColor: "rgba(255, 255, 255, 0.6)",
      },
      grid: {
        vertLines: { color: "rgba(255, 255, 255, 0.1)" },
        horzLines: { color: "rgba(255, 255, 255, 0.1)" },
      },
      rightPriceScale: {
        borderColor: "rgba(255, 255, 255, 0.2)",
      },
      timeScale: {
        borderColor: "rgba(255, 255, 255, 0.2)",
        timeVisible: true,
      },
    });

    const lineSeries = chart.addLineSeries({
      color: "#10b981",
      lineWidth: 2,
    });

    const chartData = data.map((d) => ({
      time: Math.floor(d.t / 1000),
      value: d.equity,
    }));

    lineSeries.setData(chartData);
    chart.timeScale().fitContent();
    chartRef.current = chart;

    const handleResize = () => {
      if (chartContainerRef.current && chartRef.current) {
        chartRef.current.applyOptions({ width: chartContainerRef.current.clientWidth });
      }
    };

    window.addEventListener("resize", handleResize);
    return () => {
      window.removeEventListener("resize", handleResize);
      if (chartRef.current) {
        chartRef.current.remove();
      }
    };
  }, [data]);

  if (data.length === 0) {
    return (
      <div className="h-[250px] flex items-center justify-center text-muted-foreground">
        No equity data for this period
      </div>
    );
  }

  return <div ref={chartContainerRef} className="h-[250px]" data-testid="equity-curve-chart" />;
}

function TradeRow({ trade }: { trade: Trade }) {
  const isOpen = trade.action.includes("OPEN");
  const isManual = trade.source === "MANUAL";
  const pnlColor = trade.pnl && trade.pnl >= 0 ? "text-emerald-400" : "text-red-400";

  return (
    <div className="flex items-center justify-between p-2 rounded-md bg-muted/50 hover-elevate" data-testid={`trade-row-${trade.id}`}>
      <div className="flex items-center gap-3">
        <Badge
          className={`${isOpen ? "bg-blue-500/20 text-blue-400" : "bg-orange-500/20 text-orange-400"} border-0 text-xs`}
        >
          {trade.action.replace("_MANUAL", "").replace("_PARTIAL", "")}
        </Badge>
        <span className="font-medium">{trade.symbol.replace("USDT", "")}</span>
        {isManual && (
          <Badge className="bg-yellow-500/20 text-yellow-400 border-0 text-xs">M</Badge>
        )}
      </div>
      <div className="flex items-center gap-4 text-sm">
        <span className="font-mono text-muted-foreground">
          ${trade.price.toFixed(4)}
        </span>
        <span className="font-mono">
          {trade.qty.toFixed(4)}
        </span>
        {trade.pnl !== null && (
          <span className={`font-mono ${pnlColor}`}>
            ${trade.pnl.toFixed(2)}
          </span>
        )}
        <span className="text-xs text-muted-foreground">
          {new Date(trade.timestamp).toLocaleTimeString()}
        </span>
      </div>
    </div>
  );
}
