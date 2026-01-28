import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { queryClient, apiRequest } from "@/lib/queryClient";
import {
  Wallet,
  TrendingUp,
  TrendingDown,
  Play,
  Pause,
  RotateCcw,
  Settings,
  AlertCircle,
  Clock,
  DollarSign,
  Percent,
  Activity,
} from "lucide-react";
import type { PaperAccountState, PaperSettings, Position, Trade } from "@shared/schema";

function formatCurrency(value: number): string {
  return value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatPercent(value: number): string {
  const sign = value >= 0 ? "+" : "";
  return `${sign}${value.toFixed(2)}%`;
}

function PnlDisplay({ value, showSign = true }: { value: number; showSign?: boolean }) {
  const isPositive = value >= 0;
  return (
    <span className={isPositive ? "text-emerald-400" : "text-red-400"}>
      {showSign && (isPositive ? "+" : "")}
      ${formatCurrency(Math.abs(value))}
    </span>
  );
}

function StatCard({ title, value, icon: Icon, variant = "default", testId }: { 
  title: string; 
  value: React.ReactNode; 
  icon: React.ComponentType<{ className?: string }>;
  variant?: "default" | "success" | "danger" | "warning";
  testId?: string;
}) {
  const variants = {
    default: "bg-card",
    success: "bg-emerald-500/10 border-emerald-500/20",
    danger: "bg-red-500/10 border-red-500/20",
    warning: "bg-yellow-500/10 border-yellow-500/20",
  };

  return (
    <Card className={variants[variant]} data-testid={testId}>
      <CardContent className="p-4">
        <div className="flex items-center gap-3">
          <div className={`p-2 rounded-md ${variant === "default" ? "bg-muted" : "bg-transparent"}`}>
            <Icon className={`w-5 h-5 ${variant === "success" ? "text-emerald-400" : variant === "danger" ? "text-red-400" : variant === "warning" ? "text-yellow-400" : "text-muted-foreground"}`} />
          </div>
          <div>
            <div className="text-xs text-muted-foreground">{title}</div>
            <div className="text-lg font-bold font-mono">{value}</div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function PositionRow({ position }: { position: Position }) {
  const isPositive = position.unrealizedPnl >= 0;

  return (
    <div className="grid grid-cols-8 gap-2 p-3 border-b border-border last:border-0 text-sm items-center" data-testid={`row-position-${position.symbol}`}>
      <div className="font-medium">{position.symbol}</div>
      <div className="text-emerald-400 font-medium">LONG</div>
      <div className="font-mono text-xs">${position.entryPrice.toFixed(4)}</div>
      <div className="font-mono text-xs">${position.markPrice.toFixed(4)}</div>
      <div className="font-mono text-xs">{position.qty.toFixed(4)}</div>
      <div className="font-mono text-xs">{position.leverage}x</div>
      <div className={`font-mono text-xs ${isPositive ? "text-emerald-400" : "text-red-400"}`}>
        {isPositive ? "+" : ""}{formatPercent(position.unrealizedPnlPercent)}
      </div>
      <div className={`font-mono text-xs ${isPositive ? "text-emerald-400" : "text-red-400"}`}>
        <PnlDisplay value={position.unrealizedPnl} />
      </div>
    </div>
  );
}

function TradeRow({ trade }: { trade: Trade }) {
  return (
    <div className="grid grid-cols-7 gap-2 p-3 border-b border-border last:border-0 text-sm items-center" data-testid={`row-trade-${trade.id}`}>
      <div className="font-mono text-xs text-muted-foreground">
        {new Date(trade.timestamp).toLocaleString()}
      </div>
      <div className="font-medium">{trade.symbol}</div>
      <Badge className={`${trade.action === "OPEN" ? "bg-emerald-500/20 text-emerald-400" : "bg-red-500/20 text-red-400"} border-0 w-fit`}>
        {trade.action}
      </Badge>
      <div className="font-mono text-xs">${trade.price.toFixed(4)}</div>
      <div className="font-mono text-xs">{trade.qty.toFixed(4)}</div>
      <div className="font-mono text-xs text-muted-foreground">-${trade.fee.toFixed(4)}</div>
      <div className="text-xs truncate" title={trade.reason}>{trade.reason}</div>
    </div>
  );
}

function SettingsDialog({ currentSettings, onSave }: { currentSettings?: PaperSettings; onSave: (settings: PaperSettings) => void }) {
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<PaperSettings>(currentSettings || {
    initialEquityUSDT: 10000,
    riskPerTrade: 0.01,
    leverage: 3,
    feeRate: 0.0004,
    maxOpenPositions: 3,
    tradeOnSignal: "CONFIRM",
    minStopLossPct: 0.02,
    takeProfitRR: 2,
  });

  const handleSave = () => {
    onSave(settings);
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" data-testid="button-settings">
          <Settings className="w-4 h-4 mr-2" />
          Settings
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Paper Trading Settings</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4 py-4">
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Initial Equity (USDT)</Label>
              <Input
                type="number"
                value={settings.initialEquityUSDT}
                onChange={(e) => setSettings({ ...settings, initialEquityUSDT: parseFloat(e.target.value) || 10000 })}
                data-testid="input-initial-equity"
              />
            </div>
            <div className="space-y-2">
              <Label>Risk Per Trade (%)</Label>
              <Input
                type="number"
                step="0.1"
                value={settings.riskPerTrade * 100}
                onChange={(e) => setSettings({ ...settings, riskPerTrade: (parseFloat(e.target.value) || 1) / 100 })}
                data-testid="input-risk-per-trade"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Leverage</Label>
              <Input
                type="number"
                value={settings.leverage}
                onChange={(e) => setSettings({ ...settings, leverage: parseInt(e.target.value) || 3 })}
                data-testid="input-leverage"
              />
            </div>
            <div className="space-y-2">
              <Label>Max Open Positions</Label>
              <Input
                type="number"
                value={settings.maxOpenPositions}
                onChange={(e) => setSettings({ ...settings, maxOpenPositions: parseInt(e.target.value) || 3 })}
                data-testid="input-max-positions"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Fee Rate (%)</Label>
              <Input
                type="number"
                step="0.01"
                value={settings.feeRate * 100}
                onChange={(e) => setSettings({ ...settings, feeRate: (parseFloat(e.target.value) || 0.04) / 100 })}
                data-testid="input-fee-rate"
              />
            </div>
            <div className="space-y-2">
              <Label>Trade On Signal</Label>
              <Select
                value={settings.tradeOnSignal}
                onValueChange={(v) => setSettings({ ...settings, tradeOnSignal: v as "CONFIRM" | "READY" })}
              >
                <SelectTrigger data-testid="select-trade-on-signal">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="CONFIRM">Yellow (Confirm)</SelectItem>
                  <SelectItem value="READY">Green (Ready)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Min Stop Loss (%)</Label>
              <Input
                type="number"
                step="0.5"
                value={settings.minStopLossPct * 100}
                onChange={(e) => setSettings({ ...settings, minStopLossPct: (parseFloat(e.target.value) || 2) / 100 })}
                data-testid="input-min-stop-loss"
              />
            </div>
            <div className="space-y-2">
              <Label>Take Profit RR</Label>
              <Input
                type="number"
                step="0.5"
                value={settings.takeProfitRR}
                onChange={(e) => setSettings({ ...settings, takeProfitRR: parseFloat(e.target.value) || 2 })}
                data-testid="input-take-profit-rr"
              />
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button onClick={handleSave} data-testid="button-save-settings">Save Settings</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function PaperAccount() {
  const { toast } = useToast();

  const { data: state, isLoading } = useQuery<PaperAccountState>({
    queryKey: ["/api/paper/state"],
    refetchInterval: 5000,
  });

  const resetMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/paper/reset"),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/paper/state"] });
      toast({ title: "Account reset", description: "Paper account has been reset to initial state" });
    },
  });

  const toggleMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/paper/toggle"),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/paper/state"] });
      toast({ title: state?.isPaused ? "Auto-trading resumed" : "Auto-trading paused" });
    },
  });

  const settingsMutation = useMutation({
    mutationFn: (settings: PaperSettings) => apiRequest("POST", "/api/paper/settings", settings),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/paper/state"] });
      toast({ title: "Settings saved" });
    },
  });

  if (isLoading) {
    return (
      <div className="min-h-screen bg-background p-4 md:p-6">
        <div className="max-w-6xl mx-auto space-y-6">
          <Skeleton className="h-8 w-64" />
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-24" />
            ))}
          </div>
          <Skeleton className="h-96" />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background p-4 md:p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Paper Trading Account</h1>
            <p className="text-sm text-muted-foreground">
              Simulated trading with automatic signal-based entries
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Badge className={`${state?.isPaused ? "bg-yellow-500/20 text-yellow-400" : "bg-emerald-500/20 text-emerald-400"} border-0`}>
              {state?.isPaused ? "Paused" : "Active"}
            </Badge>
          </div>
        </div>

        <Card className="bg-muted/30 border-border">
          <CardContent className="p-3">
            <div className="flex items-center gap-2 text-xs">
              <AlertCircle className="w-4 h-4 text-primary" />
              <span className="text-muted-foreground">
                This is a <strong className="text-foreground">paper trading account</strong>. All trades are simulated. No real orders are placed and no real funds are used.
              </span>
            </div>
          </CardContent>
        </Card>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <StatCard
            title="Total Equity"
            value={`$${formatCurrency(state?.equity || 0)}`}
            icon={Wallet}
            testId="card-equity"
          />
          <StatCard
            title="Unrealized P&L"
            value={<PnlDisplay value={state?.unrealizedPnl || 0} />}
            icon={state?.unrealizedPnl && state.unrealizedPnl >= 0 ? TrendingUp : TrendingDown}
            variant={state?.unrealizedPnl && state.unrealizedPnl >= 0 ? "success" : "danger"}
            testId="card-unrealized-pnl"
          />
          <StatCard
            title="Realized P&L"
            value={<PnlDisplay value={state?.realizedPnl || 0} />}
            icon={DollarSign}
            variant={state?.realizedPnl && state.realizedPnl >= 0 ? "success" : "danger"}
            testId="card-realized-pnl"
          />
          <StatCard
            title="Win Rate"
            value={state?.totalTrades ? `${((state.winningTrades / state.totalTrades) * 100).toFixed(1)}%` : "N/A"}
            icon={Percent}
            variant={state?.winRate && state.winRate >= 0.5 ? "success" : "warning"}
            testId="card-win-rate"
          />
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <StatCard
            title="Available Cash"
            value={`$${formatCurrency(state?.cash || 0)}`}
            icon={DollarSign}
            testId="card-cash"
          />
          <StatCard
            title="Open Positions"
            value={state?.openPositionsCount || 0}
            icon={Activity}
            testId="card-open-positions"
          />
          <StatCard
            title="Total Trades"
            value={state?.totalTrades || 0}
            icon={Clock}
            testId="card-total-trades"
          />
          <StatCard
            title="Winning Trades"
            value={state?.winningTrades || 0}
            icon={TrendingUp}
            variant="success"
            testId="card-winning-trades"
          />
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant={state?.isPaused ? "default" : "secondary"}
            onClick={() => toggleMutation.mutate()}
            disabled={toggleMutation.isPending}
            data-testid="button-toggle-trading"
          >
            {state?.isPaused ? <Play className="w-4 h-4 mr-2" /> : <Pause className="w-4 h-4 mr-2" />}
            {state?.isPaused ? "Resume Trading" : "Pause Trading"}
          </Button>
          <Button
            variant="outline"
            onClick={() => resetMutation.mutate()}
            disabled={resetMutation.isPending}
            data-testid="button-reset-account"
          >
            <RotateCcw className="w-4 h-4 mr-2" />
            Reset Account
          </Button>
          <SettingsDialog onSave={(settings) => settingsMutation.mutate(settings)} />
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Open Positions</CardTitle>
            <CardDescription>Current positions with real-time P&L updates</CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            {state?.positions && state.positions.length > 0 ? (
              <div>
                <div className="grid grid-cols-8 gap-2 p-3 border-b border-border text-xs text-muted-foreground font-medium bg-muted/30">
                  <div>Symbol</div>
                  <div>Side</div>
                  <div>Entry Price</div>
                  <div>Mark Price</div>
                  <div>Quantity</div>
                  <div>Leverage</div>
                  <div>P&L %</div>
                  <div>P&L USDT</div>
                </div>
                <ScrollArea className="max-h-[300px]">
                  {state.positions.map((position) => (
                    <PositionRow key={position.id} position={position} />
                  ))}
                </ScrollArea>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
                <Activity className="w-8 h-8 mb-2" />
                <p>No open positions</p>
                <p className="text-xs">Positions will appear when signals trigger entries</p>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Trade History</CardTitle>
            <CardDescription>All executed trades with entry/exit details</CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            {state?.trades && state.trades.length > 0 ? (
              <div>
                <div className="grid grid-cols-7 gap-2 p-3 border-b border-border text-xs text-muted-foreground font-medium bg-muted/30">
                  <div>Time</div>
                  <div>Symbol</div>
                  <div>Action</div>
                  <div>Price</div>
                  <div>Quantity</div>
                  <div>Fee</div>
                  <div>Reason</div>
                </div>
                <ScrollArea className="max-h-[400px]">
                  {state.trades.slice().reverse().map((trade) => (
                    <TradeRow key={trade.id} trade={trade} />
                  ))}
                </ScrollArea>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
                <Clock className="w-8 h-8 mb-2" />
                <p>No trades yet</p>
                <p className="text-xs">Trade history will appear after positions are opened</p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
