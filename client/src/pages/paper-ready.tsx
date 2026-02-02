import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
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
  Zap,
  Settings
} from "lucide-react";
import type { PaperReadyState, PaperReadyPosition, PaperReadyTrade } from "@shared/schema";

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

function PositionCard({ position }: { position: PaperReadyPosition }) {
  const unrealizedPnl = position.unrealizedPnl ?? 0;
  const pnlColor = unrealizedPnl >= 0 ? "text-emerald-400" : "text-red-400";
  const pnlBg = unrealizedPnl >= 0 ? "bg-emerald-500/10" : "bg-red-500/10";

  return (
    <Card className="hover-elevate" data-testid={`position-card-${position.symbol}`}>
      <CardContent className="p-3 space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="font-medium text-sm">{position.symbol}</span>
            <Badge className="bg-emerald-500/20 text-emerald-400 border-0 text-[10px]">LONG</Badge>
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
            <span className="font-mono">{(position.qty ?? 0).toFixed(4)}</span>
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
          <span>TP: ${(position.takeProfitPrice ?? 0).toFixed(6)}</span>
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

export default function PaperReady() {
  const { toast } = useToast();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsForm, setSettingsForm] = useState({
    initialCapital: 1000,
    capitalPerTrade: 500,
    leverage: 20,
    maxPositions: 1,
    slPct: 2.5,
    tpPct: 6,
  });

  const { data: state, isLoading } = useQuery<PaperReadyState>({
    queryKey: ["/api/paper-ready/state"],
    refetchInterval: 3000,
  });

  const settingsMutation = useMutation({
    mutationFn: (settings: Partial<typeof settingsForm>) => 
      apiRequest("POST", "/api/paper-ready/settings", settings),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/paper-ready/state"] });
      toast({ title: "Settings updated", description: "Paper Ready settings have been saved" });
      setSettingsOpen(false);
    },
    onError: (err: Error) => {
      toast({ title: "Failed to update settings", description: err.message, variant: "destructive" });
    },
  });

  const resetMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/paper-ready/reset"),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/paper-ready/state"] });
      toast({ title: "Account reset", description: `Paper Ready account reset to $${state?.params?.initialCapital || 1000}` });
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
              <CardDescription>Click Settings to adjust trading parameters</CardDescription>
            </div>
            <Dialog open={settingsOpen} onOpenChange={(open) => {
              setSettingsOpen(open);
              if (open && state?.params) {
                setSettingsForm({
                  initialCapital: state.params.initialCapital,
                  capitalPerTrade: state.params.capitalPerTrade,
                  leverage: state.params.leverage,
                  maxPositions: state.params.maxPositions,
                  slPct: state.params.slPct,
                  tpPct: state.params.tpPct,
                });
              }
            }}>
              <DialogTrigger asChild>
                <Button variant="outline" size="sm" data-testid="button-settings">
                  <Settings className="w-4 h-4 mr-1" />
                  Settings
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Paper Ready Settings</DialogTitle>
                  <DialogDescription>
                    Adjust trading parameters. Changing capital will reset your account.
                  </DialogDescription>
                </DialogHeader>
                <div className="grid gap-4 py-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="initialCapital">Initial Capital ($)</Label>
                      <Input
                        id="initialCapital"
                        type="number"
                        value={settingsForm.initialCapital}
                        onChange={(e) => setSettingsForm(prev => ({ ...prev, initialCapital: Number(e.target.value) }))}
                        data-testid="input-initial-capital"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="capitalPerTrade">Capital Per Trade ($)</Label>
                      <Input
                        id="capitalPerTrade"
                        type="number"
                        value={settingsForm.capitalPerTrade}
                        onChange={(e) => setSettingsForm(prev => ({ ...prev, capitalPerTrade: Number(e.target.value) }))}
                        data-testid="input-capital-per-trade"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="leverage">Leverage</Label>
                      <Input
                        id="leverage"
                        type="number"
                        value={settingsForm.leverage}
                        onChange={(e) => setSettingsForm(prev => ({ ...prev, leverage: Number(e.target.value) }))}
                        data-testid="input-leverage"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="maxPositions">Max Positions</Label>
                      <Input
                        id="maxPositions"
                        type="number"
                        value={settingsForm.maxPositions}
                        onChange={(e) => setSettingsForm(prev => ({ ...prev, maxPositions: Number(e.target.value) }))}
                        data-testid="input-max-positions"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="slPct">Stop Loss (%)</Label>
                      <Input
                        id="slPct"
                        type="number"
                        step="0.1"
                        value={settingsForm.slPct}
                        onChange={(e) => setSettingsForm(prev => ({ ...prev, slPct: Number(e.target.value) }))}
                        data-testid="input-sl-pct"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="tpPct">Take Profit (%)</Label>
                      <Input
                        id="tpPct"
                        type="number"
                        step="0.1"
                        value={settingsForm.tpPct}
                        onChange={(e) => setSettingsForm(prev => ({ ...prev, tpPct: Number(e.target.value) }))}
                        data-testid="input-tp-pct"
                      />
                    </div>
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setSettingsOpen(false)} data-testid="button-cancel-settings">
                    Cancel
                  </Button>
                  <Button 
                    onClick={() => settingsMutation.mutate(settingsForm)}
                    disabled={settingsMutation.isPending}
                    data-testid="button-save-settings"
                  >
                    Save Settings
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </div>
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
              <div className="font-mono font-bold">{state?.params?.maxPositions || 1}</div>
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
            <Badge variant="outline">{state?.positions?.length || 0} / {state?.params?.maxPositions || 1}</Badge>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {state?.positions && state.positions.length > 0 ? (
            <div className="max-h-[300px] overflow-y-auto">
              <div className="p-4 space-y-3">
                {state.positions.map((position, index) => (
                  <PositionCard key={`pos-${position.id}-${index}`} position={position} />
                ))}
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center py-8 px-4 text-muted-foreground">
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
            <div className="max-h-[350px] overflow-y-auto">
              <div className="pr-4">
                {state.trades.map((trade, index) => (
                  <TradeRow key={`trade-${trade.id}-${index}`} trade={trade} />
                ))}
              </div>
            </div>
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
