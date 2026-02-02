import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter, DialogDescription } from "@/components/ui/dialog";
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
  ArrowUpDown,
  Settings
} from "lucide-react";

interface PaperBiPosition {
  id: string;
  symbol: string;
  side: "LONG" | "SHORT";
  entryPrice: number;
  markPrice: number;
  qty: number;
  qtyRemaining: number;
  notional: number;
  marginUsed: number;
  leverage: number;
  unrealizedPnl: number;
  unrealizedPnlPercent: number;
  entryMode: string;
  peakHigh?: number;
  demandLow?: number;
  stopLossPrice: number;
  openedAt: number;
}

interface PaperBiTrade {
  id: string;
  symbol: string;
  side: "LONG" | "SHORT";
  action: string;
  price: number;
  qty: number;
  notional: number;
  fee: number;
  pnl: number | null;
  reason: string;
  timestamp: number;
}

interface BiRegimeInfo {
  regime: string;
  detectedAt: number;
}

interface PaperBiState {
  cash: number;
  equity: number;
  unrealizedPnl: number;
  realizedPnl: number;
  totalFees: number;
  isPaused: boolean;
  winRate: number;
  winningTrades: number;
  totalTrades: number;
  positions: PaperBiPosition[];
  trades: PaperBiTrade[];
  regimes: Record<string, BiRegimeInfo>;
  params: {
    initialCapital: number;
    marginPerTrade: number;
    leverage: number;
    maxPositions: number;
    stopLossPct: number;
  };
}

function StatCard({ title, value, icon: Icon, variant = "default", testId, isLive }: { 
  title: string; 
  value: React.ReactNode; 
  icon: React.ComponentType<{ className?: string }>;
  variant?: "default" | "success" | "danger" | "warning";
  testId?: string;
  isLive?: boolean;
}) {
  const variants = {
    default: "bg-card",
    success: "bg-emerald-500/10 border-emerald-500/20",
    danger: "bg-red-500/10 border-red-500/20",
    warning: "bg-yellow-500/10 border-yellow-500/20",
  };
  const heartbeatClass = isLive ? (variant === "success" ? "heartbeat-profit" : variant === "danger" ? "heartbeat-loss" : "") : "";

  return (
    <Card className={variants[variant]} data-testid={testId}>
      <CardContent className="p-3 sm:p-4">
        <div className="flex items-center gap-2 sm:gap-3">
          <div className={`p-1.5 sm:p-2 rounded-md ${variant === "default" ? "bg-muted" : "bg-transparent"}`}>
            <Icon className={`w-4 h-4 sm:w-5 sm:h-5 ${variant === "success" ? "text-emerald-400" : variant === "danger" ? "text-red-400" : variant === "warning" ? "text-yellow-400" : "text-muted-foreground"}`} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[10px] sm:text-xs text-muted-foreground truncate">{title}</div>
            <div className={`text-sm sm:text-lg font-bold font-mono truncate ${heartbeatClass}`}>{value}</div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function PositionCard({ position }: { position: PaperBiPosition }) {
  const unrealizedPnl = position.unrealizedPnl ?? 0;
  const pnlColor = unrealizedPnl >= 0 ? "text-emerald-400" : "text-red-400";
  const pnlBg = unrealizedPnl >= 0 ? "bg-emerald-500/10" : "bg-red-500/10";
  const sideColor = position.side === "LONG" ? "bg-emerald-500/20 text-emerald-400" : "bg-red-500/20 text-red-400";

  return (
    <Card className="hover-elevate" data-testid={`position-card-${position.symbol}`}>
      <CardContent className="p-3 space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="font-medium text-sm">{position.symbol}</span>
            <Badge className={`${sideColor} border-0 text-[10px]`}>{position.side}</Badge>
            <Badge variant="outline" className="text-[10px]">{position.entryMode}</Badge>
          </div>
          <Badge className={`${pnlBg} ${pnlColor} border-0 font-mono text-xs`}>
            {unrealizedPnl >= 0 ? "+" : ""}${unrealizedPnl.toFixed(2)}
          </Badge>
        </div>
        
        <div className="grid grid-cols-2 gap-2 text-xs">
          <div>
            <span className="text-muted-foreground">Entry: </span>
            <span className="font-mono">${(position.entryPrice ?? 0).toFixed(6)}</span>
          </div>
          <div>
            <span className="text-muted-foreground">Mark: </span>
            <span className="font-mono">${(position.markPrice ?? 0).toFixed(6)}</span>
          </div>
          <div>
            <span className="text-muted-foreground">Qty: </span>
            <span className="font-mono">{(position.qtyRemaining ?? 0).toFixed(4)} / {(position.qty ?? 0).toFixed(4)}</span>
          </div>
          <div>
            <span className="text-muted-foreground">Notional: </span>
            <span className="font-mono">${(position.notional ?? 0).toFixed(2)}</span>
          </div>
          <div>
            <span className="text-muted-foreground">Margin: </span>
            <span className="font-mono">${(position.marginUsed ?? 0).toFixed(2)}</span>
          </div>
          <div>
            <span className="text-muted-foreground">PnL%: </span>
            <span className={`font-mono ${pnlColor}`}>{(position.unrealizedPnlPercent ?? 0).toFixed(2)}%</span>
          </div>
        </div>
        
        <div className="flex justify-between text-[10px] text-muted-foreground">
          <span>SL: ${(position.stopLossPrice ?? 0).toFixed(6)}</span>
          {position.side === "LONG" && position.peakHigh && (
            <span>Peak: ${position.peakHigh.toFixed(6)}</span>
          )}
          {position.side === "SHORT" && position.demandLow && (
            <span>Demand: ${position.demandLow.toFixed(6)}</span>
          )}
        </div>
        
        <div className="text-[10px] text-muted-foreground">
          Opened: {new Date(position.openedAt).toLocaleString()}
        </div>
      </CardContent>
    </Card>
  );
}

function TradeRow({ trade }: { trade: PaperBiTrade }) {
  const actionColors: Record<string, string> = {
    OPEN_PRE_PUMP: "bg-blue-500/20 text-blue-400",
    OPEN_PEAK_FAIL: "bg-purple-500/20 text-purple-400",
    OPEN_BREAKDOWN_RETEST: "bg-orange-500/20 text-orange-400",
    OPEN_CONTINUATION: "bg-cyan-500/20 text-cyan-400",
    CLOSE_TP1: "bg-emerald-500/20 text-emerald-400",
    CLOSE_TP2: "bg-emerald-500/20 text-emerald-400",
    CLOSE_RUNNER: "bg-yellow-500/20 text-yellow-400",
    CLOSE_SL: "bg-red-500/20 text-red-400",
    CLOSE_STALL: "bg-orange-500/20 text-orange-400",
    CLOSE_MANUAL: "bg-gray-500/20 text-gray-400",
  };

  const sideColor = trade.side === "LONG" ? "bg-emerald-500/20 text-emerald-400" : "bg-red-500/20 text-red-400";
  const pnlValue = trade.pnl ?? 0;
  const hasPnl = trade.pnl !== null && trade.pnl !== undefined;
  const isProfit = pnlValue >= 0;

  return (
    <div className="p-3 border-b border-border last:border-0 space-y-2" data-testid={`trade-row-${trade.id}`}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 flex-wrap">
          <Badge className={`${sideColor} border-0 text-[10px]`}>{trade.side}</Badge>
          <Badge className={`${actionColors[trade.action] || "bg-gray-500/20 text-gray-400"} border-0 text-[10px]`}>
            {trade.action.replace("OPEN_", "").replace("CLOSE_", "")}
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
          <span className="text-muted-foreground">Price: <span className="font-mono text-foreground">${(trade.price ?? 0).toFixed(6)}</span></span>
          <span className="text-muted-foreground">Qty: <span className="font-mono text-foreground">{(trade.qty ?? 0).toFixed(4)}</span></span>
          <span className="text-muted-foreground">Value: <span className="font-mono text-foreground">${(trade.notional ?? 0).toFixed(2)}</span></span>
          <span className="text-muted-foreground">Fee: <span className="font-mono text-foreground">-${(trade.fee ?? 0).toFixed(4)}</span></span>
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

function RegimeBadge({ regime }: { regime: string }) {
  const colors: Record<string, string> = {
    TREND_UP: "bg-emerald-500/20 text-emerald-400",
    TREND_DOWN: "bg-red-500/20 text-red-400",
    RANGE: "bg-blue-500/20 text-blue-400",
    PARABOLIC_UP: "bg-yellow-500/20 text-yellow-400",
    PARABOLIC_DOWN: "bg-orange-500/20 text-orange-400",
  };
  return (
    <Badge className={`${colors[regime] || "bg-gray-500/20 text-gray-400"} border-0 text-[10px]`}>
      {regime}
    </Badge>
  );
}

export default function PaperBi() {
  const { toast } = useToast();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsForm, setSettingsForm] = useState({
    initialCapital: 1000,
    marginPerTrade: 500,
    leverage: 15,
    maxPositions: 1,
    stopLossPct: 0.02,
  });

  const { data: state, isLoading } = useQuery<PaperBiState>({
    queryKey: ["/api/paper-bi/state"],
    refetchInterval: 3000,
  });

  const settingsMutation = useMutation({
    mutationFn: (settings: Partial<typeof settingsForm>) => 
      apiRequest("POST", "/api/paper-bi/settings", settings),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/paper-bi/state"] });
      toast({ title: "Settings updated", description: "Paper Bi settings have been saved" });
      setSettingsOpen(false);
    },
    onError: (err: Error) => {
      toast({ title: "Failed to update settings", description: err.message, variant: "destructive" });
    },
  });

  const resetMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/paper-bi/reset"),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/paper-bi/state"] });
      toast({ title: "Account reset", description: `Paper Bi account reset to $${state?.params?.initialCapital || 1000}` });
    },
    onError: (err: Error) => {
      toast({ title: "Failed to reset", description: err.message, variant: "destructive" });
    },
  });

  const toggleMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/paper-bi/toggle"),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/paper-bi/state"] });
      toast({ title: state?.isPaused ? "Trading resumed" : "Trading paused" });
    },
    onError: (err: Error) => {
      toast({ title: "Failed to toggle", description: err.message, variant: "destructive" });
    },
  });

  const closeAllMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/paper-bi/close-all"),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/paper-bi/state"] });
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

  const regimeEntries = state?.regimes ? Object.entries(state.regimes) : [];

  return (
    <main className="max-w-7xl mx-auto px-4 py-6 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <ArrowUpDown className="w-6 h-6 text-primary" />
            Paper Bi (Auto Long+Short {state?.params?.leverage || 15}x)
          </h1>
          <p className="text-sm text-muted-foreground">Bi-directional auto trading - Regime-based entries</p>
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
          value={`$${(state?.equity ?? 0).toFixed(2)}`}
          icon={DollarSign}
          variant={state && state.equity >= (state.params?.initialCapital || 1000) ? "success" : "danger"}
        />
        <StatCard 
          title="Cash" 
          value={`$${(state?.cash ?? 0).toFixed(2)}`}
          icon={DollarSign}
          variant="default"
        />
        <StatCard 
          title="Unrealized P&L" 
          value={`${(state?.unrealizedPnl ?? 0) >= 0 ? "+" : ""}$${(state?.unrealizedPnl ?? 0).toFixed(2)}`}
          icon={(state?.unrealizedPnl ?? 0) >= 0 ? TrendingUp : TrendingDown}
          variant={(state?.unrealizedPnl ?? 0) >= 0 ? "success" : "danger"}
          isLive={(state?.unrealizedPnl ?? 0) !== 0}
        />
        <StatCard 
          title="Realized P&L" 
          value={`${(state?.realizedPnl ?? 0) >= 0 ? "+" : ""}$${(state?.realizedPnl ?? 0).toFixed(2)}`}
          icon={(state?.realizedPnl ?? 0) >= 0 ? TrendingUp : TrendingDown}
          variant={(state?.realizedPnl ?? 0) >= 0 ? "success" : "danger"}
        />
        <StatCard 
          title="Total Fees" 
          value={`-$${(state?.totalFees ?? 0).toFixed(2)}`}
          icon={Percent}
          variant="default"
        />
        <StatCard 
          title="Win Rate" 
          value={<>{((state?.winRate || 0) * 100).toFixed(1)}% <span className="text-xs opacity-70">({state?.winningTrades || 0}/{state?.totalTrades || 0})</span></>}
          icon={Activity}
          variant="default"
        />
      </div>

      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-lg">Strategy Parameters</CardTitle>
              <CardDescription>Bi-directional trading with regime detection</CardDescription>
            </div>
            <Dialog open={settingsOpen} onOpenChange={(open) => {
              setSettingsOpen(open);
              if (open && state?.params) {
                setSettingsForm({
                  initialCapital: state.params.initialCapital,
                  marginPerTrade: state.params.marginPerTrade,
                  leverage: state.params.leverage,
                  maxPositions: state.params.maxPositions,
                  stopLossPct: state.params.stopLossPct,
                });
              }
            }}>
              <DialogTrigger asChild>
                <Button variant="outline" size="sm" data-testid="button-bi-settings">
                  <Settings className="w-4 h-4 mr-1" />
                  Settings
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Paper Bi Settings</DialogTitle>
                  <DialogDescription>
                    Adjust trading parameters. Changing capital will reset your account.
                  </DialogDescription>
                </DialogHeader>
                <div className="grid gap-4 py-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="biInitialCapital">Initial Capital ($)</Label>
                      <Input
                        id="biInitialCapital"
                        type="number"
                        value={settingsForm.initialCapital}
                        onChange={(e) => setSettingsForm(prev => ({ ...prev, initialCapital: Number(e.target.value) }))}
                        data-testid="input-bi-initial-capital"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="biMarginPerTrade">Margin Per Trade ($)</Label>
                      <Input
                        id="biMarginPerTrade"
                        type="number"
                        value={settingsForm.marginPerTrade}
                        onChange={(e) => setSettingsForm(prev => ({ ...prev, marginPerTrade: Number(e.target.value) }))}
                        data-testid="input-bi-margin-per-trade"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="biLeverage">Leverage</Label>
                      <Input
                        id="biLeverage"
                        type="number"
                        value={settingsForm.leverage}
                        onChange={(e) => setSettingsForm(prev => ({ ...prev, leverage: Number(e.target.value) }))}
                        data-testid="input-bi-leverage"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="biMaxPositions">Max Positions</Label>
                      <Input
                        id="biMaxPositions"
                        type="number"
                        value={settingsForm.maxPositions}
                        onChange={(e) => setSettingsForm(prev => ({ ...prev, maxPositions: Number(e.target.value) }))}
                        data-testid="input-bi-max-positions"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="biStopLossPct">Stop Loss (%)</Label>
                      <Input
                        id="biStopLossPct"
                        type="number"
                        step="0.1"
                        value={(settingsForm.stopLossPct * 100).toFixed(1)}
                        onChange={(e) => setSettingsForm(prev => ({ ...prev, stopLossPct: Number(e.target.value) / 100 }))}
                        data-testid="input-bi-sl-pct"
                      />
                    </div>
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setSettingsOpen(false)} data-testid="button-bi-cancel-settings">
                    Cancel
                  </Button>
                  <Button 
                    onClick={() => settingsMutation.mutate(settingsForm)}
                    disabled={settingsMutation.isPending}
                    data-testid="button-bi-save-settings"
                  >
                    Save Settings
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
            <div className="p-3 rounded-md bg-muted/50">
              <div className="text-muted-foreground text-xs">Initial Capital</div>
              <div className="font-mono font-bold">${state?.params?.initialCapital || 1000}</div>
            </div>
            <div className="p-3 rounded-md bg-muted/50">
              <div className="text-muted-foreground text-xs">Margin Per Trade</div>
              <div className="font-mono font-bold">${state?.params?.marginPerTrade || 500}</div>
            </div>
            <div className="p-3 rounded-md bg-muted/50">
              <div className="text-muted-foreground text-xs">Leverage</div>
              <div className="font-mono font-bold">{state?.params?.leverage || 15}x</div>
            </div>
            <div className="p-3 rounded-md bg-muted/50">
              <div className="text-muted-foreground text-xs">Max Positions</div>
              <div className="font-mono font-bold">{state?.params?.maxPositions || 1}</div>
            </div>
          </div>
          <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="p-3 rounded-md bg-emerald-500/10 text-sm">
              <span className="text-emerald-400 font-medium">LONG Entry: </span>
              <span className="text-muted-foreground">PRE_PUMP with compression + EMA alignment</span>
            </div>
            <div className="p-3 rounded-md bg-red-500/10 text-sm">
              <span className="text-red-400 font-medium">SHORT Entry: </span>
              <span className="text-muted-foreground">PEAK_FAIL or EMA20 breakdown retest</span>
            </div>
          </div>
        </CardContent>
      </Card>

      {regimeEntries.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-lg">Active Regimes</CardTitle>
            <CardDescription>Current market regime for tracked symbols</CardDescription>
          </CardHeader>
          <CardContent>
            <ScrollArea className="h-[100px]">
              <div className="flex flex-wrap gap-2 pr-4">
                {regimeEntries.slice(0, 20).map(([symbol, info]) => (
                  <div key={symbol} className="flex items-center gap-1 text-xs">
                    <span className="font-medium">{symbol}:</span>
                    <RegimeBadge regime={info.regime} />
                  </div>
                ))}
              </div>
            </ScrollArea>
          </CardContent>
        </Card>
      )}

      <div className="flex gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => toggleMutation.mutate()}
          disabled={toggleMutation.isPending}
          data-testid="button-toggle-trading-bi"
        >
          {state?.isPaused ? <Play className="w-4 h-4 mr-1" /> : <Pause className="w-4 h-4 mr-1" />}
          {state?.isPaused ? "Resume" : "Pause"}
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => closeAllMutation.mutate()}
          disabled={closeAllMutation.isPending || !state?.positions?.length}
          data-testid="button-close-all-bi"
        >
          <XCircle className="w-4 h-4 mr-1" />
          Close All
        </Button>
        <Button
          variant="destructive"
          size="sm"
          onClick={() => resetMutation.mutate()}
          disabled={resetMutation.isPending}
          data-testid="button-reset-bi"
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
            <Badge variant="outline">{state?.positions?.length || 0} / {state?.params?.maxPositions || 1}</Badge>
          </div>
        </CardHeader>
        <CardContent>
          {state?.positions && state.positions.length > 0 ? (
            <div className="space-y-3">
              {state.positions.map((position, index) => (
                <PositionCard key={`pos-${position.id}-${index}`} position={position} />
              ))}
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
              <ArrowUpDown className="w-8 h-8 mb-2" />
              <p>No open positions</p>
              <p className="text-xs">Positions open automatically based on regime detection</p>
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
