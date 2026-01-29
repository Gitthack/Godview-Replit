import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { 
  DollarSign, 
  Percent, 
  TrendingUp, 
  TrendingDown, 
  Activity, 
  Pause, 
  Play, 
  RotateCcw, 
  XCircle,
  AlertTriangle,
  Zap
} from "lucide-react";
import type { PaperReadyState, PaperReadyPosition, PaperReadyTrade } from "@shared/schema";

function StatCard({ title, value, icon: Icon, trend, suffix }: { 
  title: string; 
  value: string; 
  icon: any; 
  trend?: "up" | "down" | "neutral";
  suffix?: string;
}) {
  const trendColor = trend === "up" ? "text-emerald-400" : trend === "down" ? "text-red-400" : "text-muted-foreground";
  return (
    <Card>
      <CardContent className="p-4">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-xs text-muted-foreground">{title}</p>
            <p className={`text-lg font-bold ${trendColor}`}>{value}{suffix}</p>
          </div>
          <Icon className={`w-5 h-5 ${trendColor}`} />
        </div>
      </CardContent>
    </Card>
  );
}

function PositionCard({ position }: { position: PaperReadyPosition }) {
  const pnlColor = position.unrealizedPnl >= 0 ? "text-emerald-400" : "text-red-400";
  const pnlBg = position.unrealizedPnl >= 0 ? "bg-emerald-500/10" : "bg-red-500/10";

  return (
    <Card className="hover-elevate" data-testid={`position-card-${position.symbol}`}>
      <CardContent className="p-3 space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="font-medium text-sm">{position.symbol}</span>
            <Badge className="bg-emerald-500/20 text-emerald-400 border-0 text-[10px]">LONG</Badge>
          </div>
          <Badge className={`${pnlBg} ${pnlColor} border-0 font-mono text-xs`}>
            {position.unrealizedPnl >= 0 ? "+" : ""}${position.unrealizedPnl.toFixed(2)}
          </Badge>
        </div>
        
        <div className="grid grid-cols-2 gap-2 text-xs">
          <div>
            <span className="text-muted-foreground">Entry: </span>
            <span className="font-mono">${position.entryPrice.toFixed(6)}</span>
          </div>
          <div>
            <span className="text-muted-foreground">Mark: </span>
            <span className="font-mono">${position.markPrice.toFixed(6)}</span>
          </div>
          <div>
            <span className="text-muted-foreground">Qty: </span>
            <span className="font-mono">{position.qty.toFixed(4)}</span>
          </div>
          <div>
            <span className="text-muted-foreground">Notional: </span>
            <span className="font-mono">${position.notional.toFixed(2)}</span>
          </div>
          <div>
            <span className="text-muted-foreground">Margin: </span>
            <span className="font-mono">${position.marginUsed.toFixed(2)}</span>
          </div>
          <div>
            <span className="text-muted-foreground">PnL%: </span>
            <span className={`font-mono ${pnlColor}`}>{position.unrealizedPnlPercent.toFixed(2)}%</span>
          </div>
        </div>
        
        <div className="flex justify-between text-[10px] text-muted-foreground">
          <span>SL: ${position.stopLossPrice.toFixed(6)}</span>
          <span>TP: ${position.takeProfitPrice.toFixed(6)}</span>
        </div>
        
        <div className="text-[10px] text-muted-foreground">
          Opened: {new Date(position.openedAt).toLocaleString()}
        </div>
      </CardContent>
    </Card>
  );
}

function TradeRow({ trade }: { trade: PaperReadyTrade }) {
  const actionColors: Record<string, string> = {
    OPEN_AUTO_READY: "bg-blue-500/20 text-blue-400",
    CLOSE_TP: "bg-emerald-500/20 text-emerald-400",
    CLOSE_SL: "bg-red-500/20 text-red-400",
    CLOSE_RUNNER: "bg-orange-500/20 text-orange-400",
    CLOSE_RED: "bg-red-500/20 text-red-400",
  };

  const actionLabels: Record<string, string> = {
    OPEN_AUTO_READY: "OPEN",
    CLOSE_TP: "TP",
    CLOSE_SL: "SL",
    CLOSE_RUNNER: "RUNNER",
    CLOSE_RED: "RED",
  };

  const pnlValue = trade.pnl ?? 0;
  const hasPnl = trade.pnl !== null && trade.pnl !== undefined;
  const isProfit = pnlValue >= 0;

  return (
    <div className="p-3 border-b border-border last:border-0 space-y-2" data-testid={`trade-row-${trade.id}`}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 flex-wrap">
          <Badge className={`${actionColors[trade.action] || "bg-gray-500/20 text-gray-400"} border-0 text-[10px]`}>
            {actionLabels[trade.action] || trade.action}
          </Badge>
          <span className="font-medium text-sm">{trade.symbol}</span>
          {hasPnl && (
            <Badge className={`border-0 text-xs font-mono font-bold ${isProfit ? "bg-emerald-500/20 text-emerald-400" : "bg-red-500/20 text-red-400"}`}>
              {isProfit ? "+" : ""}${pnlValue.toFixed(2)}
            </Badge>
          )}
        </div>
      </div>
      <div className="flex items-center justify-between text-xs">
        <div className="flex gap-3 flex-wrap">
          <span className="text-muted-foreground">Price: <span className="font-mono text-foreground">${trade.price.toFixed(6)}</span></span>
          <span className="text-muted-foreground">Qty: <span className="font-mono text-foreground">{trade.qty.toFixed(4)}</span></span>
          <span className="text-muted-foreground">Value: <span className="font-mono text-foreground">${trade.notional.toFixed(2)}</span></span>
          <span className="text-muted-foreground">Fee: <span className="font-mono text-foreground">-${trade.fee.toFixed(4)}</span></span>
        </div>
        <div className="text-xs text-muted-foreground">
          {new Date(trade.timestamp).toLocaleString()}
        </div>
      </div>
      <div className="text-[10px] text-muted-foreground truncate" title={trade.reason}>
        {trade.reason}
      </div>
    </div>
  );
}

export default function PaperReady() {
  const { toast } = useToast();

  const { data: state, isLoading } = useQuery<PaperReadyState>({
    queryKey: ["/api/paper-ready/state"],
    refetchInterval: 3000,
  });

  const resetMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/paper-ready/reset"),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/paper-ready/state"] });
      toast({ title: "Account reset", description: "Paper Ready account reset to $1,000" });
    },
    onError: (err: Error) => {
      toast({ title: "Failed to reset", description: err.message, variant: "destructive" });
    },
  });

  const toggleMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/paper-ready/toggle"),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/paper-ready/state"] });
      toast({ title: state?.isPaused ? "Trading resumed" : "Trading paused" });
    },
    onError: (err: Error) => {
      toast({ title: "Failed to toggle", description: err.message, variant: "destructive" });
    },
  });

  const closeAllMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/paper-ready/close-all"),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/paper-ready/state"] });
      toast({ title: "All positions closed" });
    },
    onError: (err: Error) => {
      toast({ title: "Failed to close all", description: err.message, variant: "destructive" });
    },
  });

  if (isLoading) {
    return (
      <main className="max-w-7xl mx-auto px-4 py-6 space-y-6">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-20" />
          ))}
        </div>
        <Skeleton className="h-48" />
        <Skeleton className="h-96" />
      </main>
    );
  }

  const equityTrend = state ? (state.equity >= (state.params?.initialCapital || 1000) ? "up" : "down") : "neutral";
  const pnlTrend = state ? (state.realizedPnl >= 0 ? "up" : "down") : "neutral";

  return (
    <main className="max-w-7xl mx-auto px-4 py-6 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Zap className="w-6 h-6 text-primary" />
            Paper Trading (1K 20x)
          </h1>
          <p className="text-sm text-muted-foreground">Simulated trading - Ready signal auto-entry</p>
        </div>
        <div className="flex items-center gap-2">
          <Badge className={state?.isPaused ? "bg-yellow-500/20 text-yellow-400" : "bg-emerald-500/20 text-emerald-400"}>
            {state?.isPaused ? "PAUSED" : "AUTO TRADING"}
          </Badge>
        </div>
      </div>

      <Card className="border-yellow-500/30 bg-yellow-500/5">
        <CardContent className="p-3">
          <div className="flex items-center gap-2 text-yellow-400 text-sm">
            <AlertTriangle className="w-4 h-4" />
            <span>This is a simulation. No real orders are placed. For educational purposes only.</span>
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3">
        <StatCard 
          title="Equity" 
          value={`$${state?.equity.toFixed(2) || "0.00"}`}
          icon={DollarSign}
          trend={equityTrend}
        />
        <StatCard 
          title="Cash" 
          value={`$${state?.cash.toFixed(2) || "0.00"}`}
          icon={DollarSign}
          trend="neutral"
        />
        <StatCard 
          title="Unrealized P&L" 
          value={`$${state?.unrealizedPnl.toFixed(2) || "0.00"}`}
          icon={state?.unrealizedPnl && state.unrealizedPnl >= 0 ? TrendingUp : TrendingDown}
          trend={state?.unrealizedPnl && state.unrealizedPnl >= 0 ? "up" : "down"}
        />
        <StatCard 
          title="Realized P&L" 
          value={`$${state?.realizedPnl.toFixed(2) || "0.00"}`}
          icon={state?.realizedPnl && state.realizedPnl >= 0 ? TrendingUp : TrendingDown}
          trend={pnlTrend}
        />
        <StatCard 
          title="Total Fees" 
          value={`$${state?.totalFees.toFixed(2) || "0.00"}`}
          icon={Percent}
          trend="neutral"
        />
        <StatCard 
          title="Win Rate" 
          value={`${((state?.winRate || 0) * 100).toFixed(1)}%`}
          icon={Activity}
          trend="neutral"
          suffix={` (${state?.winningTrades || 0}/${state?.totalTrades || 0})`}
        />
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg">Fixed Strategy Parameters</CardTitle>
          <CardDescription>These parameters cannot be changed</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4 text-sm">
            <div className="p-3 rounded-md bg-muted/50">
              <div className="text-muted-foreground text-xs">Initial Capital</div>
              <div className="font-mono font-bold">${state?.params?.initialCapital || 1000}</div>
            </div>
            <div className="p-3 rounded-md bg-muted/50">
              <div className="text-muted-foreground text-xs">Capital Per Trade</div>
              <div className="font-mono font-bold">${state?.params?.capitalPerTrade || 500}</div>
            </div>
            <div className="p-3 rounded-md bg-muted/50">
              <div className="text-muted-foreground text-xs">Leverage</div>
              <div className="font-mono font-bold">{state?.params?.leverage || 20}x</div>
            </div>
            <div className="p-3 rounded-md bg-muted/50">
              <div className="text-muted-foreground text-xs">Max Positions</div>
              <div className="font-mono font-bold">{state?.params?.maxPositions || 2}</div>
            </div>
            <div className="p-3 rounded-md bg-muted/50">
              <div className="text-muted-foreground text-xs">Stop Loss</div>
              <div className="font-mono font-bold text-red-400">{state?.params?.slPct || 2.5}%</div>
            </div>
            <div className="p-3 rounded-md bg-muted/50">
              <div className="text-muted-foreground text-xs">Take Profit</div>
              <div className="font-mono font-bold text-emerald-400">{state?.params?.tpPct || 6}%</div>
            </div>
          </div>
          <div className="mt-4 p-3 rounded-md bg-primary/10 text-sm">
            <span className="text-primary font-medium">Trigger: </span>
            <span>Ready (GREEN) signal only - auto opens long position</span>
          </div>
        </CardContent>
      </Card>

      <div className="flex gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => toggleMutation.mutate()}
          disabled={toggleMutation.isPending}
          data-testid="button-toggle-trading"
        >
          {state?.isPaused ? <Play className="w-4 h-4 mr-1" /> : <Pause className="w-4 h-4 mr-1" />}
          {state?.isPaused ? "Resume" : "Pause"}
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => closeAllMutation.mutate()}
          disabled={closeAllMutation.isPending || !state?.positions?.length}
          data-testid="button-close-all"
        >
          <XCircle className="w-4 h-4 mr-1" />
          Close All
        </Button>
        <Button
          variant="destructive"
          size="sm"
          onClick={() => resetMutation.mutate()}
          disabled={resetMutation.isPending}
          data-testid="button-reset"
        >
          <RotateCcw className="w-4 h-4 mr-1" />
          Reset
        </Button>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center gap-2">
            <Activity className="w-5 h-5 text-primary" />
            <CardTitle className="text-lg">Open Positions</CardTitle>
            <Badge variant="outline">{state?.positions?.length || 0} / {state?.params?.maxPositions || 2}</Badge>
          </div>
        </CardHeader>
        <CardContent>
          {state?.positions && state.positions.length > 0 ? (
            <ScrollArea className="h-[250px]">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pr-4">
                {state.positions.map((position, index) => (
                  <PositionCard key={`pos-${position.id}-${index}`} position={position} />
                ))}
              </div>
            </ScrollArea>
          ) : (
            <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
              <Activity className="w-8 h-8 mb-2" />
              <p>No open positions</p>
              <p className="text-xs">Positions open automatically on Ready (GREEN) signals</p>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg">Trade History</CardTitle>
          <CardDescription>All entries and exits with reasons</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {state?.trades && state.trades.length > 0 ? (
            <ScrollArea className="h-[350px]">
              <div className="pr-4">
                {state.trades.map((trade, index) => (
                  <TradeRow key={`trade-${trade.id}-${index}`} trade={trade} />
                ))}
              </div>
            </ScrollArea>
          ) : (
            <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
              <Activity className="w-8 h-8 mb-2" />
              <p>No trades yet</p>
              <p className="text-xs">Trades will appear here when positions are opened or closed</p>
            </div>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
