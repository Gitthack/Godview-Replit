import { useState, useEffect, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ScrollArea } from "@/components/ui/scroll-area";
import { StatCard } from "@/components/ui/stat-card";
import { PageHeader } from "@/components/ui/page-header";
import { PageContainer } from "@/components/ui/page-container";
import { 
  Activity, TrendingUp, TrendingDown, DollarSign, Percent, 
  AlertTriangle, Pause, Play, Wallet, Target, Copy, Check, ClipboardList,
  Beaker, BarChart3, Shield, Zap, Trophy, Skull, ChevronDown, ChevronUp
} from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import type { DailyState, DailyPosition, Trade } from "@shared/schema";

const ACCOUNTS = [
  { id: "paper", name: "InTeL", icon: Wallet, color: "text-blue-400" },
  { id: "paper-v2", name: "InTeL v2", icon: Wallet, color: "text-cyan-400" },
  { id: "shortlab", name: "Short Lab", icon: Beaker, color: "text-red-400" },
];

const DEFAULT_THRESHOLDS = {
  maxDrawdownPct: 5,
  consecutiveLosses: 3,
  feesRatio: 0.15,
};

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

export default function Daily() {
  const queryClient = useQueryClient();
  const [selectedAccount, setSelectedAccount] = useState("paper");
  const [selectedDay, setSelectedDay] = useState<string>("");
  const [thresholds, setThresholds] = useState(DEFAULT_THRESHOLDS);

  const { data: days } = useQuery<string[]>({
    queryKey: ["/api/daily/days"],
  });

  useEffect(() => {
    if (days && days.length > 0 && !selectedDay) {
      setSelectedDay(days[0]);
    }
  }, [days, selectedDay]);

  const { data: state, isLoading } = useQuery<DailyState>({
    queryKey: ["/api/daily/state", selectedAccount, selectedDay],
    queryFn: async () => {
      const params = new URLSearchParams({ account: selectedAccount });
      if (selectedDay) params.append("day", selectedDay);
      const res = await fetch(`/api/daily/state?${params.toString()}`);
      if (!res.ok) throw new Error("Failed to fetch daily state");
      return res.json();
    },
    enabled: !!selectedDay,
    refetchInterval: 5000,
  });

  const toggleMutation = useMutation({
    mutationFn: () => apiRequest("POST", `/api/daily/toggle?account=${selectedAccount}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/daily/state"] });
    },
  });

  const alerts = [];
  if (state?.today) {
    if (state.today.drawdownMaxPct >= thresholds.maxDrawdownPct) {
      alerts.push({ type: "danger", message: `Max Drawdown ${state.today.drawdownMaxPct.toFixed(2)}% >= ${thresholds.maxDrawdownPct}%` });
    }
    if (state.today.consecutiveLosses >= thresholds.consecutiveLosses) {
      alerts.push({ type: "warning", message: `Consecutive Losses: ${state.today.consecutiveLosses} >= ${thresholds.consecutiveLosses}` });
    }
    if (state.today.feesRatio >= thresholds.feesRatio) {
      alerts.push({ type: "warning", message: `Fees Ratio ${(state.today.feesRatio * 100).toFixed(1)}% - Trading too frequently` });
    }
  }

  const AccountIcon = ACCOUNTS.find(a => a.id === selectedAccount)?.icon || Wallet;

  return (
    <PageContainer>
      <PageHeader
        icon={Activity}
        title="Daily Live P&L"
        badge={{ text: "SIMULATION ONLY", variant: "warning" }}
        actions={
          <>
            <Select value={selectedAccount} onValueChange={setSelectedAccount}>
              <SelectTrigger className="w-[160px]" data-testid="select-account">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ACCOUNTS.map(acc => (
                  <SelectItem key={acc.id} value={acc.id}>
                    <div className="flex items-center gap-2">
                      <acc.icon className={`w-4 h-4 ${acc.color}`} />
                      {acc.name}
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={selectedDay} onValueChange={setSelectedDay}>
              <SelectTrigger className="w-[140px]" data-testid="select-day">
                <SelectValue placeholder="Select day" />
              </SelectTrigger>
              <SelectContent>
                {days?.map(day => (
                  <SelectItem key={day} value={day}>{day}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              size="sm"
              variant={state?.account?.autoEnabled ? "default" : "outline"}
              onClick={() => toggleMutation.mutate()}
              disabled={toggleMutation.isPending}
              data-testid="button-toggle-auto"
            >
              {state?.account?.autoEnabled ? (
                <>
                  <Pause className="w-4 h-4 mr-1" /> Pause Auto
                </>
              ) : (
                <>
                  <Play className="w-4 h-4 mr-1" /> Resume Auto
                </>
              )}
            </Button>
          </>
        }
      />

      {alerts.length > 0 && (
        <div className="space-y-2">
          {alerts.map((alert, i) => (
            <div 
              key={i} 
              className={`flex items-center gap-2 p-3 rounded-md ${
                alert.type === "danger" ? "bg-red-500/20 border border-red-500/30" : "bg-yellow-500/20 border border-yellow-500/30"
              }`}
            >
              <AlertTriangle className={`w-5 h-5 ${alert.type === "danger" ? "text-red-400" : "text-yellow-400"}`} />
              <span className={alert.type === "danger" ? "text-red-300" : "text-yellow-300"}>
                {alert.message}
              </span>
            </div>
          ))}
        </div>
      )}

      {isLoading ? (
        <div className="text-center py-12 text-muted-foreground">Loading...</div>
      ) : state && state.today ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <StatCard
              title="Today P&L"
              value={`${((state.today.pnlRealized ?? 0) + (state.today.pnlUnrealized ?? 0)) >= 0 ? "+" : ""}$${((state.today.pnlRealized ?? 0) + (state.today.pnlUnrealized ?? 0)).toFixed(2)}`}
              subtitle={`R: $${(state.today.pnlRealized ?? 0).toFixed(2)} | U: $${(state.today.pnlUnrealized ?? 0).toFixed(2)}`}
              icon={DollarSign}
              variant={((state.today.pnlRealized ?? 0) + (state.today.pnlUnrealized ?? 0)) >= 0 ? "success" : "danger"}
            />
            <StatCard
              title="Today Return"
              value={`${(state.today.returnPct ?? 0) >= 0 ? "+" : ""}${(state.today.returnPct ?? 0).toFixed(2)}%`}
              subtitle={`Start: $${(state.today.startEquity ?? 0).toFixed(0)} → End: $${(state.today.endEquity ?? 0).toFixed(0)}`}
              icon={(state.today.returnPct ?? 0) >= 0 ? TrendingUp : TrendingDown}
              variant={(state.today.returnPct ?? 0) >= 0 ? "success" : "danger"}
            />
            <StatCard
              title="Drawdown"
              value={`-${(state.today.drawdownNowPct ?? 0).toFixed(2)}%`}
              subtitle={`Max: -${(state.today.drawdownMaxPct ?? 0).toFixed(2)}%`}
              icon={TrendingDown}
              variant={(state.today.drawdownMaxPct ?? 0) >= thresholds.maxDrawdownPct ? "danger" : "warning"}
            />
            <StatCard
              title="Fees Today"
              value={`-$${(state.today.fees ?? 0).toFixed(2)}`}
              subtitle={`Ratio: ${((state.today.feesRatio ?? 0) * 100).toFixed(1)}%`}
              icon={Percent}
              variant="default"
            />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <StatCard
              title="Gross Notional"
              value={`$${(state.today.grossNotional ?? 0).toFixed(0)}`}
              icon={BarChart3}
              variant="default"
            />
            <StatCard
              title="Net Exposure"
              value={`$${(state.today.netExposure ?? 0).toFixed(0)}`}
              icon={Shield}
              variant="default"
            />
            <StatCard
              title="Leverage"
              value={`${(state.today.leverageUsed ?? 0).toFixed(2)}x`}
              icon={Zap}
              variant={(state.today.leverageUsed ?? 0) > 5 ? "warning" : "default"}
            />
            <StatCard
              title="Concentration"
              value={`${(state.today.concentrationTop1Pct ?? 0).toFixed(0)}% / ${(state.today.concentrationTop3Pct ?? 0).toFixed(0)}%`}
              subtitle="Top1 / Top3"
              icon={Target}
              variant="default"
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <Card className="lg:col-span-2">
              <CardHeader className="py-3">
                <CardTitle className="text-sm">Intraday Equity Curve ({state.timezone})</CardTitle>
              </CardHeader>
              <CardContent>
                <EquityCurveChart data={state.equityCurve} />
              </CardContent>
            </Card>

            <div className="space-y-4">
              <Card>
                <CardHeader className="py-3">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <Trophy className="w-4 h-4 text-emerald-400" />
                    Top Winners
                  </CardTitle>
                </CardHeader>
                <CardContent className="py-2">
                  {state.today.topWinners.length === 0 ? (
                    <div className="text-muted-foreground text-sm text-center py-2">No winners today</div>
                  ) : (
                    <div className="space-y-1">
                      {state.today.topWinners.map((w, i) => (
                        <div key={i} className="flex justify-between items-center">
                          <span className="font-medium text-sm">{w.symbol.replace("USDT", "")}</span>
                          <span className="font-mono text-emerald-400 text-sm">+${w.pnl.toFixed(2)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="py-3">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <Skull className="w-4 h-4 text-red-400" />
                    Top Losers
                  </CardTitle>
                </CardHeader>
                <CardContent className="py-2">
                  {state.today.topLosers.length === 0 ? (
                    <div className="text-muted-foreground text-sm text-center py-2">No losers today</div>
                  ) : (
                    <div className="space-y-1">
                      {state.today.topLosers.map((w, i) => (
                        <div key={i} className="flex justify-between items-center">
                          <span className="font-medium text-sm">{w.symbol.replace("USDT", "")}</span>
                          <span className="font-mono text-red-400 text-sm">${w.pnl.toFixed(2)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <StatCard
              title="Trades Today"
              value={(state.today.tradesCount ?? 0).toString()}
              icon={Activity}
              variant="default"
            />
            <StatCard
              title="Win Rate"
              value={`${((state.today.winRate ?? 0) * 100).toFixed(1)}%`}
              icon={Percent}
              variant={(state.today.winRate ?? 0) >= 0.5 ? "success" : "danger"}
            />
            <StatCard
              title="Profit Factor"
              value={state.today.profitFactor == null ? "-" : state.today.profitFactor === Infinity ? "∞" : state.today.profitFactor.toFixed(2)}
              icon={TrendingUp}
              variant={(state.today.profitFactor ?? 0) >= 1 ? "success" : "danger"}
            />
            <StatCard
              title="Avg Win"
              value={`+$${(state.today.avgWin ?? 0).toFixed(2)}`}
              icon={TrendingUp}
              variant="success"
            />
            <StatCard
              title="Avg Loss"
              value={`-$${(state.today.avgLoss ?? 0).toFixed(2)}`}
              icon={TrendingDown}
              variant="danger"
            />
          </div>

          {state.positions.length > 0 && (
            <Card>
              <CardHeader className="py-3">
                <CardTitle className="text-sm">Open Positions ({state.positions.length})</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-2">
                  {state.positions.map((pos, i) => (
                    <PositionRow key={i} position={pos} />
                  ))}
                </div>
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader className="py-3">
              <CardTitle className="text-sm">Trades Today ({state.trades.length})</CardTitle>
            </CardHeader>
            <CardContent>
              {state.trades.length === 0 ? (
                <div className="text-center py-4 text-muted-foreground">No trades today</div>
              ) : (
                <ScrollArea className="h-[200px]">
                  <div className="space-y-1">
                    {state.trades.map((trade) => (
                      <TradeRow key={trade.id} trade={trade} />
                    ))}
                  </div>
                </ScrollArea>
              )}
            </CardContent>
          </Card>

          <ReviewLog state={state} accountName={ACCOUNTS.find(a => a.id === selectedAccount)?.name || selectedAccount} selectedAccount={selectedAccount} />
        </div>
      ) : (
        <div className="text-center py-12 text-muted-foreground">
          Select a day to view performance
        </div>
      )}
    </PageContainer>
  );
}

function EquityCurveChart({ data }: { data: { t: number; equity: number }[] }) {
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<ReturnType<typeof window.LightweightCharts.createChart> | null>(null);

  useEffect(() => {
    if (!chartContainerRef.current || data.length === 0) return;

    const loadChart = () => {
      if (!window.LightweightCharts || !chartContainerRef.current) return;

      if (chartRef.current) {
        chartRef.current.remove();
      }

      const chart = window.LightweightCharts.createChart(chartContainerRef.current, {
        width: chartContainerRef.current.clientWidth,
        height: 200,
        layout: {
          background: { type: window.LightweightCharts.ColorType.Solid, color: "transparent" },
          textColor: "rgba(255, 255, 255, 0.6)",
        },
        grid: {
          vertLines: { color: "rgba(255, 255, 255, 0.1)" },
          horzLines: { color: "rgba(255, 255, 255, 0.1)" },
        },
        rightPriceScale: { borderColor: "rgba(255, 255, 255, 0.2)" },
        timeScale: { borderColor: "rgba(255, 255, 255, 0.2)", timeVisible: true },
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
    };

    if (window.LightweightCharts) {
      loadChart();
    } else {
      const script = document.createElement("script");
      script.src = "https://unpkg.com/lightweight-charts@4.1.0/dist/lightweight-charts.standalone.production.js";
      script.onload = loadChart;
      document.head.appendChild(script);
    }

    return () => {
      if (chartRef.current) {
        chartRef.current.remove();
        chartRef.current = null;
      }
    };
  }, [data]);

  if (data.length === 0) {
    return (
      <div className="h-[200px] flex items-center justify-center text-muted-foreground text-sm">
        No equity data for this period
      </div>
    );
  }

  return <div ref={chartContainerRef} className="h-[200px]" data-testid="equity-curve-chart" />;
}

function PositionRow({ position }: { position: DailyPosition }) {
  const pnlColor = position.uPnl >= 0 ? "text-emerald-400" : "text-red-400";

  return (
    <div className="flex items-center justify-between p-2 rounded-md bg-muted/50 text-sm" data-testid={`position-row-${position.symbol}`}>
      <div className="flex items-center gap-3">
        <Badge className={`${position.side === "LONG" ? "bg-emerald-500/20 text-emerald-400" : "bg-red-500/20 text-red-400"} border-0 text-xs`}>
          {position.side}
        </Badge>
        <span className="font-medium">{position.symbol.replace("USDT", "")}</span>
      </div>
      <div className="flex items-center gap-4 font-mono text-xs">
        <span className="text-muted-foreground">Entry: ${position.entry.toFixed(4)}</span>
        <span className="text-muted-foreground">Mark: ${position.mark.toFixed(4)}</span>
        <span className="text-muted-foreground">${position.notional.toFixed(0)}</span>
        <span className={pnlColor}>{position.uPnl >= 0 ? "+" : ""}${position.uPnl.toFixed(2)}</span>
      </div>
    </div>
  );
}

function TradeRow({ trade }: { trade: Trade }) {
  const isOpen = trade.action.includes("OPEN");
  const pnlColor = trade.pnl !== null ? (trade.pnl >= 0 ? "text-emerald-400" : "text-red-400") : "";

  return (
    <div className="flex items-center justify-between p-2 rounded-md bg-muted/50 text-sm" data-testid={`trade-row-${trade.id}`}>
      <div className="flex items-center gap-2">
        <Badge className={`${isOpen ? "bg-blue-500/20 text-blue-400" : "bg-orange-500/20 text-orange-400"} border-0 text-xs`}>
          {trade.action.replace("_MANUAL", "").replace("_PARTIAL", "").slice(0, 8)}
        </Badge>
        <span className="font-medium">{trade.symbol.replace("USDT", "")}</span>
      </div>
      <div className="flex items-center gap-3 font-mono text-xs">
        <span className="text-muted-foreground">${trade.price.toFixed(4)}</span>
        {trade.pnl !== null && (
          <span className={pnlColor}>{trade.pnl >= 0 ? "+" : ""}${trade.pnl.toFixed(2)}</span>
        )}
        <span className="text-muted-foreground">
          {new Date(trade.timestamp).toLocaleTimeString()}
        </span>
      </div>
    </div>
  );
}

function generateReviewLog(state: DailyState, accountName: string): string {
  const t = state.today;
  const totalPnl = (t.pnlRealized ?? 0) + (t.pnlUnrealized ?? 0);
  const lines: string[] = [];

  lines.push(`========== ${accountName} | ${state.dayKey} ==========`);
  lines.push(`Equity: $${t.startEquity.toFixed(2)} -> $${t.endEquity.toFixed(2)}`);
  lines.push(`P&L: ${totalPnl >= 0 ? "+" : ""}$${totalPnl.toFixed(2)} (${(t.returnPct ?? 0) >= 0 ? "+" : ""}${(t.returnPct ?? 0).toFixed(2)}%)`);
  lines.push(`  Realized: $${(t.pnlRealized ?? 0).toFixed(2)} | Unrealized: $${(t.pnlUnrealized ?? 0).toFixed(2)}`);
  lines.push(`Drawdown: -${(t.drawdownNowPct ?? 0).toFixed(2)}% (Max: -${(t.drawdownMaxPct ?? 0).toFixed(2)}%)`);
  lines.push(`Fees: -$${(t.fees ?? 0).toFixed(2)} (Ratio: ${((t.feesRatio ?? 0) * 100).toFixed(1)}%)`);
  lines.push("");
  lines.push(`--- Stats ---`);
  lines.push(`Trades: ${t.tradesCount ?? 0} | Win Rate: ${((t.winRate ?? 0) * 100).toFixed(1)}%`);
  lines.push(`PF: ${t.profitFactor == null ? "-" : t.profitFactor === Infinity ? "INF" : t.profitFactor.toFixed(2)} | Avg W: +$${(t.avgWin ?? 0).toFixed(2)} | Avg L: -$${(t.avgLoss ?? 0).toFixed(2)}`);
  lines.push(`Leverage: ${(t.leverageUsed ?? 0).toFixed(2)}x | Notional: $${(t.grossNotional ?? 0).toFixed(0)} | Consec Loss: ${t.consecutiveLosses ?? 0}`);

  if (t.topWinners.length > 0) {
    lines.push("");
    lines.push(`--- Top Winners ---`);
    t.topWinners.forEach(w => lines.push(`  ${w.symbol.replace("USDT", "")}: +$${w.pnl.toFixed(2)}`));
  }
  if (t.topLosers.length > 0) {
    lines.push("");
    lines.push(`--- Top Losers ---`);
    t.topLosers.forEach(w => lines.push(`  ${w.symbol.replace("USDT", "")}: $${w.pnl.toFixed(2)}`));
  }

  if (state.positions.length > 0) {
    lines.push("");
    lines.push(`--- Open Positions (${state.positions.length}) ---`);
    state.positions.forEach(p => {
      const pnlStr = p.uPnl >= 0 ? `+$${p.uPnl.toFixed(2)}` : `$${p.uPnl.toFixed(2)}`;
      lines.push(`  ${p.side} ${p.symbol.replace("USDT", "")} | Entry: $${p.entry.toFixed(4)} | Mark: $${p.mark.toFixed(4)} | Notional: $${p.notional.toFixed(0)} | uPnL: ${pnlStr}`);
      const details: string[] = [];
      if (p.signalReason) details.push(`Reason: ${p.signalReason}`);
      if (p.entryMode) details.push(`Mode: ${p.entryMode}`);
      if (p.regime) details.push(`Regime: ${p.regime}`);
      if (details.length > 0) lines.push(`    ${details.join(" | ")}`);
      const params: string[] = [];
      if (p.stopLoss) params.push(`SL: $${p.stopLoss.toFixed(4)}`);
      if (p.takeProfit) params.push(`TP: $${p.takeProfit.toFixed(4)}`);
      if (p.leverage) params.push(`Lev: ${p.leverage}x`);
      if (params.length > 0) lines.push(`    ${params.join(" | ")}`);
    });
  }

  if (state.trades.length > 0) {
    lines.push("");
    lines.push(`--- Trades (${state.trades.length}) ---`);
    state.trades.forEach(tr => {
      const time = new Date(tr.timestamp).toLocaleTimeString();
      const action = tr.action.replace("_MANUAL", "").replace("_PARTIAL", "");
      const pnlStr = tr.pnl !== null ? ` | PnL: ${tr.pnl >= 0 ? "+" : ""}$${tr.pnl.toFixed(2)}` : "";
      const feeStr = tr.fee > 0 ? ` | Fee: $${tr.fee.toFixed(4)}` : "";
      lines.push(`  [${time}] ${action} ${tr.symbol.replace("USDT", "")} @ $${tr.price.toFixed(4)}${pnlStr}${feeStr}`);
      if (tr.reason) {
        lines.push(`    -> ${tr.reason}`);
      }
    });
  }

  lines.push("");
  lines.push(`========== END ==========`);
  return lines.join("\n");
}

interface MonthlyTradeDetail {
  timestamp: number;
  symbol: string;
  action: string;
  price: number;
  qty: number;
  notional: number;
  fee: number;
  pnl: number | null;
  reason: string;
  side?: string;
}

interface MonthlyDayBreakdown {
  day: string;
  pnl: number;
  trades: number;
  equity: number;
  startEquity: number;
  endEquity: number;
  returnPct: number;
  fees: number;
  winRate: number;
  profitFactor: number;
  avgWin: number;
  avgLoss: number;
  drawdownMaxPct: number;
  topWinners: { symbol: string; pnl: number }[];
  topLosers: { symbol: string; pnl: number }[];
  tradeDetails: MonthlyTradeDetail[];
}

interface MonthlySummary {
  reportVersion?: string;
  month: string;
  account: string;
  startEquity: number;
  endEquity: number;
  returnPct: number;
  totalPnl: number;
  realizedPnl: number;
  unrealizedPnl: number;
  fees: number;
  tradesCount: number;
  winRate: number;
  profitFactor: number;
  avgWin: number;
  avgLoss: number;
  maxDrawdownPct: number;
  tradingDays: number;
  openPositionsCount: number;
  reconciliation: {
    equityDelta: number;
    explainedDelta: number;
    realizedPnl: number;
    unrealizedPnl: number;
    fees: number;
    depositsWithdrawals: number;
    sumCashDeltaUsd: number;
    residual: number;
    warning: string | null;
  };
  dailyBreakdown: MonthlyDayBreakdown[];
}

function generateMonthlyLog(summary: MonthlySummary, accountName: string): string {
  const lines: string[] = [];
  lines.push(`========== ${accountName} | Monthly: ${summary.month} | ${summary.reportVersion || "unknown"} ==========`);
  lines.push(`Equity: $${summary.startEquity.toFixed(2)} -> $${summary.endEquity.toFixed(2)}`);
  lines.push(`Return: ${summary.returnPct >= 0 ? "+" : ""}${summary.returnPct.toFixed(2)}%`);
  lines.push(`Total P&L: ${summary.totalPnl >= 0 ? "+" : ""}$${summary.totalPnl.toFixed(2)}`);
  lines.push(`  Realized P&L:   ${summary.realizedPnl >= 0 ? "+" : ""}$${summary.realizedPnl.toFixed(2)}`);
  lines.push(`  Unrealized P&L: ${(summary.unrealizedPnl ?? 0) >= 0 ? "+" : ""}$${(summary.unrealizedPnl ?? 0).toFixed(2)} (${summary.openPositionsCount ?? 0} open)`);
  lines.push(`Fees: -$${summary.fees.toFixed(2)}`);
  lines.push(`Max Drawdown: -${summary.maxDrawdownPct.toFixed(2)}%`);

  if (summary.reconciliation) {
    const r = summary.reconciliation;
    lines.push("");
    lines.push(`--- Reconciliation ---`);
    lines.push(`Equity Delta:       ${r.equityDelta >= 0 ? "+" : ""}$${r.equityDelta.toFixed(2)}`);
    lines.push(`  Sum Cash Delta:   ${(r.sumCashDeltaUsd ?? 0) >= 0 ? "+" : ""}$${(r.sumCashDeltaUsd ?? 0).toFixed(2)}`);
    lines.push(`  Unrealized P&L:   ${(r.unrealizedPnl ?? 0) >= 0 ? "+" : ""}$${(r.unrealizedPnl ?? 0).toFixed(2)}`);
    lines.push(`  Deposits/Wdrwls:  $${(r.depositsWithdrawals ?? 0).toFixed(2)}`);
    lines.push(`Explained Delta:    ${r.explainedDelta >= 0 ? "+" : ""}$${r.explainedDelta.toFixed(2)} (sumCashDelta + unrealized + deposits)`);
    lines.push(`  (Realized P&L:    ${(r.realizedPnl ?? summary.realizedPnl) >= 0 ? "+" : ""}$${(r.realizedPnl ?? summary.realizedPnl).toFixed(2)})`);
    lines.push(`  (Fees:            -$${(r.fees ?? summary.fees).toFixed(2)})`);
    lines.push(`Residual:           ${r.residual >= 0 ? "+" : ""}$${r.residual.toFixed(2)}`);
    if (r.warning) {
      lines.push(`WARNING: ${r.warning}`);
    }
  }

  lines.push("");
  lines.push(`--- Monthly Stats ---`);
  lines.push(`Trades: ${summary.tradesCount} | Trading Days: ${summary.tradingDays}`);
  lines.push(`Win Rate: ${(summary.winRate * 100).toFixed(1)}%`);
  lines.push(`PF: ${summary.profitFactor === Infinity ? "INF" : summary.profitFactor.toFixed(2)}`);
  lines.push(`Avg Win: +$${summary.avgWin.toFixed(2)} | Avg Loss: -$${summary.avgLoss.toFixed(2)}`);

  if (summary.dailyBreakdown.length > 0) {
    for (const d of summary.dailyBreakdown) {
      lines.push("");
      lines.push(`╔══════════════════════════════════════`);
      lines.push(`║ ${d.day}`);
      lines.push(`╚══════════════════════════════════════`);
      lines.push(`Equity: $${d.startEquity.toFixed(2)} -> $${d.endEquity.toFixed(2)}`);
      const dayPnlStr = d.pnl >= 0 ? `+$${d.pnl.toFixed(2)}` : `$${d.pnl.toFixed(2)}`;
      const dayRetStr = d.returnPct >= 0 ? `+${d.returnPct.toFixed(2)}%` : `${d.returnPct.toFixed(2)}%`;
      lines.push(`P&L: ${dayPnlStr} (${dayRetStr})`);
      lines.push(`Fees: -$${d.fees.toFixed(2)} | Drawdown: -${d.drawdownMaxPct.toFixed(2)}%`);
      lines.push(`Trades: ${d.trades} | Win Rate: ${(d.winRate * 100).toFixed(1)}% | PF: ${d.profitFactor === Infinity ? "INF" : d.profitFactor.toFixed(2)}`);
      lines.push(`Avg W: +$${d.avgWin.toFixed(2)} | Avg L: -$${d.avgLoss.toFixed(2)}`);

      if (d.topWinners.length > 0) {
        lines.push("");
        lines.push(`  Top Winners:`);
        d.topWinners.forEach(w => lines.push(`    ${w.symbol.replace("USDT", "")}: +$${w.pnl.toFixed(2)}`));
      }
      if (d.topLosers.length > 0) {
        lines.push("");
        lines.push(`  Top Losers:`);
        d.topLosers.forEach(w => lines.push(`    ${w.symbol.replace("USDT", "")}: $${w.pnl.toFixed(2)}`));
      }

      if (d.tradeDetails.length > 0) {
        lines.push("");
        lines.push(`  Trades (${d.tradeDetails.length}):`);
        for (const tr of d.tradeDetails) {
          const time = new Date(tr.timestamp).toLocaleTimeString();
          const action = tr.action.replace("_MANUAL", "").replace("_PARTIAL", "");
          const pnlStr = tr.pnl !== null ? ` | PnL: ${tr.pnl >= 0 ? "+" : ""}$${tr.pnl.toFixed(2)}` : "";
          const feeStr = tr.fee > 0 ? ` | Fee: $${tr.fee.toFixed(4)}` : "";
          lines.push(`    [${time}] ${action} ${tr.symbol.replace("USDT", "")} @ $${tr.price.toFixed(4)}${pnlStr}${feeStr}`);
          if (tr.reason) {
            lines.push(`      -> ${tr.reason}`);
          }
        }
      }
    }
  }

  lines.push("");
  lines.push(`========== END ==========`);
  return lines.join("\n");
}

function ReviewLog({ state, accountName, selectedAccount }: { state: DailyState; accountName: string; selectedAccount: string }) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [viewMode, setViewMode] = useState<"daily" | "monthly">("daily");
  const [selectedMonth, setSelectedMonth] = useState("");

  const { data: months } = useQuery<string[]>({
    queryKey: ["/api/daily/months"],
  });

  useEffect(() => {
    if (months && months.length > 0 && !selectedMonth) {
      setSelectedMonth(months[0]);
    }
  }, [months, selectedMonth]);

  const { data: monthlySummary, isLoading: monthlyLoading } = useQuery<MonthlySummary>({
    queryKey: ["/api/daily/monthly", selectedAccount, selectedMonth],
    queryFn: async () => {
      const res = await fetch(`/api/daily/monthly?account=${selectedAccount}&month=${selectedMonth}`);
      if (!res.ok) throw new Error("Failed to fetch monthly summary");
      return res.json();
    },
    enabled: viewMode === "monthly" && !!selectedMonth,
  });

  const logText = viewMode === "daily"
    ? generateReviewLog(state, accountName)
    : monthlySummary
      ? generateMonthlyLog(monthlySummary, accountName)
      : "Loading...";

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(logText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      const textarea = document.createElement("textarea");
      textarea.value = logText;
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      document.body.removeChild(textarea);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <Card>
      <CardHeader className="py-3">
        <div className="flex items-center justify-between">
          <CardTitle
            className="text-sm flex items-center gap-2 cursor-pointer select-none"
            onClick={() => setExpanded(!expanded)}
            data-testid="button-toggle-review-log"
          >
            <ClipboardList className="w-4 h-4 text-blue-400" />
            Review Log
            {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </CardTitle>
          <div className="flex items-center gap-2">
            {expanded && (
              <>
                <div className="flex items-center bg-muted rounded-md p-0.5">
                  <Button
                    size="sm"
                    variant={viewMode === "daily" ? "default" : "ghost"}
                    onClick={() => setViewMode("daily")}
                    className="h-6 px-2 text-xs"
                    data-testid="button-view-daily"
                  >
                    Daily
                  </Button>
                  <Button
                    size="sm"
                    variant={viewMode === "monthly" ? "default" : "ghost"}
                    onClick={() => setViewMode("monthly")}
                    className="h-6 px-2 text-xs"
                    data-testid="button-view-monthly"
                  >
                    Monthly
                  </Button>
                </div>
                {viewMode === "monthly" && months && (
                  <Select value={selectedMonth} onValueChange={setSelectedMonth}>
                    <SelectTrigger className="w-[120px] h-7 text-xs" data-testid="select-month">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {months.map(m => (
                        <SelectItem key={m} value={m}>{m}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </>
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={handleCopy}
              className="h-7 px-2 text-xs"
              data-testid="button-copy-log"
            >
              {copied ? (
                <><Check className="w-3 h-3 mr-1 text-emerald-400" /> Copied</>
              ) : (
                <><Copy className="w-3 h-3 mr-1" /> Copy</>
              )}
            </Button>
          </div>
        </div>
      </CardHeader>
      {expanded && (
        <CardContent>
          {viewMode === "monthly" && monthlyLoading ? (
            <div className="text-center py-4 text-muted-foreground text-sm">Loading monthly summary...</div>
          ) : (
            <pre className="text-xs font-mono whitespace-pre-wrap bg-muted/50 p-3 rounded-md overflow-x-auto max-h-[600px] overflow-y-auto select-all" data-testid="text-review-log">
              {logText}
            </pre>
          )}
        </CardContent>
      )}
    </Card>
  );
}
