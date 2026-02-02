import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { 
  DollarSign, 
  Percent, 
  TrendingDown, 
  Activity, 
  Pause, 
  Play, 
  RotateCcw, 
  XCircle,
  AlertTriangle,
  Settings,
  Beaker
} from "lucide-react";

interface ShortLabPosition {
  id: string;
  symbol: string;
  entryPrice: number;
  markPrice: number;
  qty: number;
  qtyRemaining: number;
  notional: number;
  marginUsed: number;
  leverage: number;
  unrealizedPnl: number;
  unrealizedPnlPercent: number;
  stopLossPrice: number;
  entryMode: string;
  openedAt: number;
  signalReason: string;
  exitPlan: {
    tp1Done: boolean;
    tp2Done: boolean;
    runnerMode: boolean;
    demandLow: number;
    barsHeld: number;
  };
}

interface ShortLabTrade {
  id: string;
  symbol: string;
  action: string;
  price: number;
  qty: number;
  notional: number;
  fee: number;
  pnl: number | null;
  reason: string;
  timestamp: number;
}

interface ShortLabSettings {
  initialEquityUSDT: number;
  marginPerTradeUSDT: number;
  leverage: number;
  maxOpenPositions: number;
  feeRate: number;
  slMode: "STRUCTURE" | "FIXED_PCT";
  stopLossPct: number;
  cooldownMs: number;
  maxDownDist20Entry: number;
  maxDownDist20S1: number;
  enableS1: boolean;
  enableS2: boolean;
  enableTimeStop: boolean;
  peakZoneBuffer: number;
  rejectWickBody: number;
  rsiRejectLevel: number;
  shortRetestBand: number;
  timeStopBars: number;
  stopBuffer: number;
  demandZoneBuffer: number;
}

interface BiRegimeInfo {
  regime: string;
  reasons: string[];
}

interface ShortLabState {
  cash: number;
  equity: number;
  unrealizedPnl: number;
  realizedPnl: number;
  totalFees: number;
  isPaused: boolean;
  autoEnabled: boolean;
  winRate: number;
  winningTrades: number;
  totalTrades: number;
  positions: ShortLabPosition[];
  trades: ShortLabTrade[];
  settings: ShortLabSettings;
  regimes: Record<string, BiRegimeInfo>;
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

function PositionCard({ position }: { position: ShortLabPosition }) {
  const unrealizedPnl = position.unrealizedPnl ?? 0;
  const pnlColor = unrealizedPnl >= 0 ? "text-emerald-400" : "text-red-400";
  const pnlBg = unrealizedPnl >= 0 ? "bg-emerald-500/10" : "bg-red-500/10";

  return (
    <Card className="hover-elevate" data-testid={`position-card-${position.symbol}`}>
      <CardContent className="p-3 space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="font-medium text-sm">{position.symbol}</span>
            <Badge className="bg-red-500/20 text-red-400 border-0 text-[10px]">SHORT</Badge>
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
          <span>Demand: ${position.exitPlan?.demandLow?.toFixed(6) ?? "N/A"}</span>
        </div>

        <div className="flex gap-1 text-[10px]">
          {position.exitPlan?.tp1Done && <Badge variant="outline" className="text-[10px]">TP1</Badge>}
          {position.exitPlan?.tp2Done && <Badge variant="outline" className="text-[10px]">TP2</Badge>}
          {position.exitPlan?.runnerMode && <Badge variant="outline" className="text-[10px]">RUNNER</Badge>}
          <span className="text-muted-foreground ml-auto">Bars: {position.exitPlan?.barsHeld ?? 0}</span>
        </div>
        
        <div className="text-[10px] text-muted-foreground">
          Opened: {new Date(position.openedAt).toLocaleString()}
        </div>
      </CardContent>
    </Card>
  );
}

function TradeRow({ trade }: { trade: ShortLabTrade }) {
  const actionColors: Record<string, string> = {
    OPEN_S1_PEAK_REJECT: "bg-purple-500/20 text-purple-400",
    OPEN_S2_BREAKDOWN_RETEST: "bg-orange-500/20 text-orange-400",
    CLOSE_TP1: "bg-emerald-500/20 text-emerald-400",
    CLOSE_TP2: "bg-emerald-500/20 text-emerald-400",
    CLOSE_RUNNER: "bg-yellow-500/20 text-yellow-400",
    CLOSE_STOP: "bg-red-500/20 text-red-400",
    CLOSE_TIME: "bg-orange-500/20 text-orange-400",
    CLOSE_MANUAL: "bg-gray-500/20 text-gray-400",
  };

  const pnlValue = trade.pnl ?? 0;
  const isProfit = pnlValue > 0;

  return (
    <div className="p-2 border-b border-border/50 space-y-1" data-testid={`trade-row-${trade.id}`}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="font-medium text-sm">{trade.symbol}</span>
          <Badge className={`border-0 text-[10px] ${actionColors[trade.action] || "bg-gray-500/20 text-gray-400"}`}>
            {trade.action}
          </Badge>
          {trade.pnl !== null && (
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

function SettingsPanel({ settings, onSave }: { settings: ShortLabSettings; onSave: (settings: Partial<ShortLabSettings>) => void }) {
  const [formData, setFormData] = useState<ShortLabSettings>(settings);
  const [activeTab, setActiveTab] = useState("account");

  const handleSave = () => {
    onSave(formData);
  };

  return (
    <div className="space-y-4">
      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList className="grid w-full grid-cols-4">
          <TabsTrigger value="account">Account</TabsTrigger>
          <TabsTrigger value="entry">Entry</TabsTrigger>
          <TabsTrigger value="exit">Exit</TabsTrigger>
          <TabsTrigger value="filters">Filters</TabsTrigger>
        </TabsList>

        <TabsContent value="account" className="space-y-4 pt-4">
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="initialEquityUSDT">Initial Equity (USDT)</Label>
              <Input
                id="initialEquityUSDT"
                type="number"
                value={formData.initialEquityUSDT}
                onChange={(e) => setFormData({ ...formData, initialEquityUSDT: parseFloat(e.target.value) || 1000 })}
                data-testid="input-initial-equity"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="marginPerTradeUSDT">Margin Per Trade (USDT)</Label>
              <Input
                id="marginPerTradeUSDT"
                type="number"
                value={formData.marginPerTradeUSDT}
                onChange={(e) => setFormData({ ...formData, marginPerTradeUSDT: parseFloat(e.target.value) || 500 })}
                data-testid="input-margin-per-trade"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="leverage">Leverage</Label>
              <Input
                id="leverage"
                type="number"
                min={1}
                max={50}
                value={formData.leverage}
                onChange={(e) => setFormData({ ...formData, leverage: parseInt(e.target.value) || 20 })}
                data-testid="input-leverage"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="maxOpenPositions">Max Positions</Label>
              <Input
                id="maxOpenPositions"
                type="number"
                min={1}
                max={5}
                value={formData.maxOpenPositions}
                onChange={(e) => setFormData({ ...formData, maxOpenPositions: parseInt(e.target.value) || 1 })}
                data-testid="input-max-positions"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="feeRate">Fee Rate</Label>
              <Input
                id="feeRate"
                type="number"
                step="0.0001"
                value={formData.feeRate}
                onChange={(e) => setFormData({ ...formData, feeRate: parseFloat(e.target.value) || 0.0004 })}
                data-testid="input-fee-rate"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="cooldownMs">Cooldown (ms)</Label>
              <Input
                id="cooldownMs"
                type="number"
                value={formData.cooldownMs}
                onChange={(e) => setFormData({ ...formData, cooldownMs: parseInt(e.target.value) || 60000 })}
                data-testid="input-cooldown"
              />
            </div>
          </div>
        </TabsContent>

        <TabsContent value="entry" className="space-y-4 pt-4">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="space-y-0.5">
                <Label>Enable S1 (Peak Double-Tap Rejection)</Label>
                <p className="text-xs text-muted-foreground">Short on supply zone rejection</p>
              </div>
              <Switch
                checked={formData.enableS1}
                onCheckedChange={(checked) => setFormData({ ...formData, enableS1: checked })}
                data-testid="switch-enable-s1"
              />
            </div>
            <div className="flex items-center justify-between">
              <div className="space-y-0.5">
                <Label>Enable S2 (Breakdown Retest Fail)</Label>
                <p className="text-xs text-muted-foreground">Short on EMA20 breakdown retest fail</p>
              </div>
              <Switch
                checked={formData.enableS2}
                onCheckedChange={(checked) => setFormData({ ...formData, enableS2: checked })}
                data-testid="switch-enable-s2"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4 pt-2">
            <div className="space-y-2">
              <Label htmlFor="peakZoneBuffer">Peak Zone Buffer</Label>
              <Input
                id="peakZoneBuffer"
                type="number"
                step="0.001"
                value={formData.peakZoneBuffer}
                onChange={(e) => setFormData({ ...formData, peakZoneBuffer: parseFloat(e.target.value) || 0.006 })}
                data-testid="input-peak-zone-buffer"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="rejectWickBody">Rejection Wick/Body Ratio</Label>
              <Input
                id="rejectWickBody"
                type="number"
                step="0.1"
                value={formData.rejectWickBody}
                onChange={(e) => setFormData({ ...formData, rejectWickBody: parseFloat(e.target.value) || 1.5 })}
                data-testid="input-reject-wick-body"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="rsiRejectLevel">RSI Reject Level</Label>
              <Input
                id="rsiRejectLevel"
                type="number"
                value={formData.rsiRejectLevel}
                onChange={(e) => setFormData({ ...formData, rsiRejectLevel: parseInt(e.target.value) || 60 })}
                data-testid="input-rsi-reject-level"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="shortRetestBand">Short Retest Band</Label>
              <Input
                id="shortRetestBand"
                type="number"
                step="0.001"
                value={formData.shortRetestBand}
                onChange={(e) => setFormData({ ...formData, shortRetestBand: parseFloat(e.target.value) || 0.002 })}
                data-testid="input-short-retest-band"
              />
            </div>
          </div>
        </TabsContent>

        <TabsContent value="exit" className="space-y-4 pt-4">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="space-y-0.5">
                <Label>Enable Time Stop</Label>
                <p className="text-xs text-muted-foreground">Auto-exit if no TP1 after N bars</p>
              </div>
              <Switch
                checked={formData.enableTimeStop}
                onCheckedChange={(checked) => setFormData({ ...formData, enableTimeStop: checked })}
                data-testid="switch-enable-time-stop"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4 pt-2">
            <div className="space-y-2">
              <Label htmlFor="slMode">Stop Loss Mode</Label>
              <Select
                value={formData.slMode}
                onValueChange={(value: "STRUCTURE" | "FIXED_PCT") => setFormData({ ...formData, slMode: value })}
              >
                <SelectTrigger data-testid="select-sl-mode">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="STRUCTURE">STRUCTURE</SelectItem>
                  <SelectItem value="FIXED_PCT">FIXED_PCT</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="stopLossPct">Stop Loss % (Fixed Mode)</Label>
              <Input
                id="stopLossPct"
                type="number"
                step="0.01"
                value={formData.stopLossPct * 100}
                onChange={(e) => setFormData({ ...formData, stopLossPct: (parseFloat(e.target.value) || 3) / 100 })}
                disabled={formData.slMode !== "FIXED_PCT"}
                data-testid="input-stop-loss-pct"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="timeStopBars">Time Stop Bars</Label>
              <Input
                id="timeStopBars"
                type="number"
                value={formData.timeStopBars}
                onChange={(e) => setFormData({ ...formData, timeStopBars: parseInt(e.target.value) || 12 })}
                data-testid="input-time-stop-bars"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="stopBuffer">Stop Buffer</Label>
              <Input
                id="stopBuffer"
                type="number"
                step="0.001"
                value={formData.stopBuffer}
                onChange={(e) => setFormData({ ...formData, stopBuffer: parseFloat(e.target.value) || 0.004 })}
                data-testid="input-stop-buffer"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="demandZoneBuffer">Demand Zone Buffer</Label>
              <Input
                id="demandZoneBuffer"
                type="number"
                step="0.001"
                value={formData.demandZoneBuffer}
                onChange={(e) => setFormData({ ...formData, demandZoneBuffer: parseFloat(e.target.value) || 0.006 })}
                data-testid="input-demand-zone-buffer"
              />
            </div>
          </div>
        </TabsContent>

        <TabsContent value="filters" className="space-y-4 pt-4">
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="maxDownDist20Entry">Max Down Dist20 Entry</Label>
              <Input
                id="maxDownDist20Entry"
                type="number"
                step="0.01"
                value={formData.maxDownDist20Entry * 100}
                onChange={(e) => setFormData({ ...formData, maxDownDist20Entry: (parseFloat(e.target.value) || -8) / 100 })}
                data-testid="input-max-down-dist20-entry"
              />
              <p className="text-xs text-muted-foreground">Block entry if price too far below EMA20 (%)</p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="maxDownDist20S1">Max Down Dist20 S1</Label>
              <Input
                id="maxDownDist20S1"
                type="number"
                step="0.01"
                value={formData.maxDownDist20S1 * 100}
                onChange={(e) => setFormData({ ...formData, maxDownDist20S1: (parseFloat(e.target.value) || -6) / 100 })}
                data-testid="input-max-down-dist20-s1"
              />
              <p className="text-xs text-muted-foreground">Block S1 entry if price too low (%)</p>
            </div>
          </div>
        </TabsContent>
      </Tabs>

      <div className="flex justify-end gap-2 pt-4 border-t">
        <Button onClick={handleSave} data-testid="button-save-settings">
          Save Settings
        </Button>
      </div>
    </div>
  );
}

export default function ShortLabPage() {
  const { toast } = useToast();
  const [settingsOpen, setSettingsOpen] = useState(false);

  const { data: state, isLoading } = useQuery<ShortLabState>({
    queryKey: ["/api/shortlab/state"],
    refetchInterval: 3000,
  });

  const toggleAutoMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/shortlab/toggleAuto");
      return res.json();
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/shortlab/state"] });
      toast({
        title: data.autoEnabled ? "Auto Trading Enabled" : "Auto Trading Paused",
        description: data.autoEnabled ? "ShortLab will now automatically open positions" : "Existing positions will still be managed",
      });
    },
  });

  const resetMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/shortlab/reset");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/shortlab/state"] });
      toast({
        title: "Account Reset",
        description: "ShortLab account has been reset to initial equity",
      });
    },
  });

  const closeAllMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/shortlab/closeAll");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/shortlab/state"] });
      toast({
        title: "All Positions Closed",
        description: "All ShortLab positions have been closed",
      });
    },
  });

  const updateSettingsMutation = useMutation({
    mutationFn: async (newSettings: Partial<ShortLabSettings>) => {
      const res = await apiRequest("POST", "/api/shortlab/settings", newSettings);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/shortlab/state"] });
      setSettingsOpen(false);
      toast({
        title: "Settings Saved",
        description: "ShortLab settings have been updated",
      });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to update settings",
        variant: "destructive",
      });
    },
  });

  if (isLoading || !state) {
    return (
      <div className="p-4 space-y-4">
        <Skeleton className="h-8 w-48" />
        <div className="grid grid-cols-4 gap-4">
          {[1, 2, 3, 4].map(i => <Skeleton key={i} className="h-20" />)}
        </div>
      </div>
    );
  }

  const equity = state.equity ?? 0;
  const cash = state.cash ?? 0;
  const unrealizedPnl = state.unrealizedPnl ?? 0;
  const realizedPnl = state.realizedPnl ?? 0;
  const totalFees = state.totalFees ?? 0;
  const winRate = state.winRate ?? 0;

  return (
    <div className="p-4 space-y-4 min-h-screen bg-background">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Beaker className="h-6 w-6 text-red-400" />
          <h1 className="text-2xl font-bold">Short Lab (Paper)</h1>
          <Badge variant="outline" className="text-orange-400 border-orange-400">
            <AlertTriangle className="h-3 w-3 mr-1" />
            SIMULATION ONLY
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
            <DialogTrigger asChild>
              <Button variant="outline" size="sm" data-testid="button-settings">
                <Settings className="h-4 w-4 mr-1" />
                Settings
              </Button>
            </DialogTrigger>
            <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>Short Lab Settings</DialogTitle>
                <DialogDescription>
                  Configure strategy parameters, entry filters, and exit rules
                </DialogDescription>
              </DialogHeader>
              {state.settings && (
                <SettingsPanel 
                  settings={state.settings} 
                  onSave={(newSettings) => updateSettingsMutation.mutate(newSettings)}
                />
              )}
            </DialogContent>
          </Dialog>

          <Button
            variant={state.autoEnabled ? "outline" : "default"}
            size="sm"
            onClick={() => toggleAutoMutation.mutate()}
            disabled={toggleAutoMutation.isPending}
            data-testid="button-toggle-auto"
          >
            {state.autoEnabled ? (
              <>
                <Pause className="h-4 w-4 mr-1" />
                Pause Auto
              </>
            ) : (
              <>
                <Play className="h-4 w-4 mr-1" />
                Resume Auto
              </>
            )}
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={() => resetMutation.mutate()}
            disabled={resetMutation.isPending}
            data-testid="button-reset"
          >
            <RotateCcw className="h-4 w-4 mr-1" />
            Reset
          </Button>

          {state.positions.length > 0 && (
            <Button
              variant="destructive"
              size="sm"
              onClick={() => closeAllMutation.mutate()}
              disabled={closeAllMutation.isPending}
              data-testid="button-close-all"
            >
              <XCircle className="h-4 w-4 mr-1" />
              Close All
            </Button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <StatCard
          title="Equity"
          value={`$${equity.toFixed(2)}`}
          icon={DollarSign}
          variant={equity >= (state.settings?.initialEquityUSDT ?? 1000) ? "success" : "danger"}
        />
        <StatCard
          title="Cash"
          value={`$${cash.toFixed(2)}`}
          icon={DollarSign}
          variant="default"
        />
        <StatCard
          title="Unrealized"
          value={`${unrealizedPnl >= 0 ? "+" : ""}$${unrealizedPnl.toFixed(2)}`}
          icon={TrendingDown}
          variant={unrealizedPnl >= 0 ? "success" : "danger"}
          isLive={unrealizedPnl !== 0}
        />
        <StatCard
          title="Realized"
          value={`${realizedPnl >= 0 ? "+" : ""}$${realizedPnl.toFixed(2)}`}
          icon={TrendingDown}
          variant={realizedPnl >= 0 ? "success" : "danger"}
        />
        <StatCard
          title="Win Rate"
          value={<>{(winRate * 100).toFixed(1)}% <span className="text-xs opacity-70">({state.winningTrades ?? 0}/{state.totalTrades ?? 0})</span></>}
          icon={Percent}
          variant={winRate >= 0.5 ? "success" : "danger"}
        />
      </div>

      <Card className="border-red-500/20">
        <CardHeader className="py-2 px-3">
          <CardTitle className="text-sm flex items-center gap-2">
            <Activity className="h-4 w-4" />
            Strategy Parameters
          </CardTitle>
        </CardHeader>
        <CardContent className="px-3 pb-3">
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
            <div className="whitespace-nowrap">
              <span className="text-muted-foreground">Capital: </span>
              <span className="font-mono font-medium">${state.settings?.initialEquityUSDT ?? 1000}</span>
            </div>
            <div className="whitespace-nowrap">
              <span className="text-muted-foreground">Per Trade: </span>
              <span className="font-mono font-medium">${state.settings?.marginPerTradeUSDT ?? 200}</span>
            </div>
            <div className="whitespace-nowrap">
              <span className="text-muted-foreground">Leverage: </span>
              <span className="font-mono font-medium">{state.settings?.leverage ?? 15}x</span>
            </div>
            <div className="whitespace-nowrap">
              <span className="text-muted-foreground">Max Pos: </span>
              <span className="font-mono font-medium">{state.settings?.maxOpenPositions ?? 1}</span>
            </div>
            <div className="whitespace-nowrap">
              <span className="text-muted-foreground">SL: </span>
              <span className="font-mono font-medium">{state.settings?.slMode ?? "STRUCTURE"}</span>
            </div>
            <div className="whitespace-nowrap">
              <span className="text-muted-foreground">Setups: </span>
              <span className="font-mono font-medium">
                {state.settings?.enableS1 ? "S1 " : ""}{state.settings?.enableS2 ? "S2" : ""}
              </span>
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="space-y-4">
        <Card>
          <CardHeader className="py-3">
            <CardTitle className="text-sm flex items-center gap-2">
              <TrendingDown className="h-4 w-4 text-red-400" />
              Open Positions ({state.positions.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="p-2">
            {state.positions.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground text-sm">
                No open positions
              </div>
            ) : (
              <ScrollArea className="h-[300px]">
                <div className="space-y-2">
                  {state.positions.map(position => (
                    <PositionCard key={position.id} position={position} />
                  ))}
                </div>
              </ScrollArea>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="py-3">
            <CardTitle className="text-sm flex items-center gap-2">
              <Activity className="h-4 w-4" />
              Trade History ({state.trades.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {state.trades.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground text-sm">
                No trades yet
              </div>
            ) : (
              <ScrollArea className="h-[300px]">
                {[...state.trades].reverse().map(trade => (
                  <TradeRow key={trade.id} trade={trade} />
                ))}
              </ScrollArea>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
