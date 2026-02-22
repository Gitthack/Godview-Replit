import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { StatCard } from "@/components/ui/stat-card";
import { PageHeader } from "@/components/ui/page-header";
import { PageContainer } from "@/components/ui/page-container";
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
  Target,
  Zap,
  Eye,
  ChevronDown,
} from "lucide-react";
import type { PaperAccountState, PaperSettings, Position, Trade, WatchState } from "@shared/schema";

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

function ExitPlanBadge({ position }: { position: Position }) {
  const ep = position.exitPlan;
  if (!ep) return null;

  const badges = [];
  if (ep.tp1Done) badges.push({ label: "TP1", color: "bg-emerald-500/20 text-emerald-400" });
  if (ep.tp2Done) badges.push({ label: "TP2", color: "bg-emerald-500/20 text-emerald-400" });
  if (ep.stallDone) badges.push({ label: "STALL", color: "bg-yellow-500/20 text-yellow-400" });
  if (ep.runnerMode) badges.push({ label: "RUNNER", color: "bg-blue-500/20 text-blue-400" });

  return (
    <div className="flex gap-1 flex-wrap">
      {badges.map(b => (
        <Badge key={b.label} className={`${b.color} border-0 text-[10px] px-1.5 py-0`}>
          {b.label}
        </Badge>
      ))}
    </div>
  );
}

function RegimeBadge({ regime }: { regime?: string }) {
  if (!regime) return null;
  
  const variants: Record<string, { bg: string; text: string; label: string }> = {
    PRE_PUMP: { bg: "bg-blue-500/20", text: "text-blue-400", label: "Pre-Pump" },
    CONTINUATION: { bg: "bg-purple-500/20", text: "text-purple-400", label: "Continuation" },
    PARABOLIC: { bg: "bg-orange-500/20", text: "text-orange-400", label: "Parabolic" },
  };

  const v = variants[regime] || { bg: "bg-muted", text: "text-muted-foreground", label: regime };

  return (
    <Badge className={`${v.bg} ${v.text} border-0 text-[10px]`}>
      {v.label}
    </Badge>
  );
}

function PositionCard({ position }: { position: Position }) {
  const isPositive = position.unrealizedPnl >= 0;
  const ep = position.exitPlan;
  const qtyPercent = ep ? ((position.qtyRemaining / position.qty) * 100).toFixed(0) : "100";

  return (
    <Card className="bg-card" data-testid={`card-position-${position.symbol}`}>
      <CardContent className="p-3 space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-md bg-muted flex items-center justify-center">
              <span className="text-xs font-mono font-bold">
                {position.symbol.replace("USDT", "").slice(0, 4)}
              </span>
            </div>
            <div>
              <div className="font-medium text-sm">{position.symbol}</div>
              <div className="flex items-center gap-1 flex-wrap">
                <Badge className="bg-emerald-500/20 text-emerald-400 border-0 text-[10px]">LONG {position.leverage}x</Badge>
                <RegimeBadge regime={position.currentRegime} />
              </div>
            </div>
          </div>
          <div className="text-right">
            <div className={`font-mono text-sm font-bold ${isPositive ? "text-emerald-400" : "text-red-400"}`}>
              {formatPercent(position.unrealizedPnlPercent)}
            </div>
            <div className={`font-mono text-xs ${isPositive ? "text-emerald-400" : "text-red-400"}`}>
              <PnlDisplay value={position.unrealizedPnl} />
            </div>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2 text-xs">
          <div>
            <div className="text-muted-foreground">Entry</div>
            <div className="font-mono">${position.entryPrice.toFixed(4)}</div>
          </div>
          <div>
            <div className="text-muted-foreground">Mark</div>
            <div className="font-mono">${position.markPrice.toFixed(4)}</div>
          </div>
          <div>
            <div className="text-muted-foreground">Qty Left</div>
            <div className="font-mono">{qtyPercent}%</div>
          </div>
        </div>

        {ep && (
          <div className="pt-2 border-t border-border">
            <div className="flex items-center justify-between mb-1">
              <span className="text-xs text-muted-foreground">Exit Plan</span>
              <ExitPlanBadge position={position} />
            </div>
            <div className="grid grid-cols-2 gap-1 text-[10px]">
              <div className="text-muted-foreground">Peak: <span className="text-foreground font-mono">${ep.peakHigh.toFixed(4)}</span></div>
              <div className="text-muted-foreground">EMA10: <span className="text-foreground font-mono">${ep.ema10.toFixed(4)}</span></div>
              <div className="text-muted-foreground">EMA20: <span className="text-foreground font-mono">${ep.ema20.toFixed(4)}</span></div>
              <div className="text-muted-foreground">Stall: <span className="text-foreground font-mono">{ep.stallCount}</span></div>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function TradeRow({ trade }: { trade: Trade }) {
  const actionColors: Record<string, string> = {
    OPEN: "bg-blue-500/20 text-blue-400",
    OPEN_MANUAL: "bg-yellow-500/20 text-yellow-400",
    ADD_MANUAL: "bg-purple-500/20 text-purple-400",
    CLOSE: "bg-red-500/20 text-red-400",
    CLOSE_PARTIAL: "bg-orange-500/20 text-orange-400",
    CLOSE_MANUAL_ALL: "bg-red-500/20 text-red-400",
    CLOSE_MANUAL_PARTIAL: "bg-orange-500/20 text-orange-400",
  };

  const getActionLabel = (action: string) => {
    const labels: Record<string, string> = {
      OPEN: "OPEN",
      OPEN_MANUAL: "MANUAL",
      ADD_MANUAL: "ADD",
      CLOSE: "CLOSE",
      CLOSE_PARTIAL: "PARTIAL",
      CLOSE_MANUAL_ALL: "M.CLOSE",
      CLOSE_MANUAL_PARTIAL: "M.PARTIAL",
    };
    return labels[action] || action;
  };

  const pnlValue = trade.pnl ?? 0;
  const hasPnl = trade.pnl !== null && trade.pnl !== undefined;
  const isProfit = pnlValue >= 0;

  return (
    <div className="p-3 border-b border-border last:border-0 space-y-2" data-testid={`row-trade-${trade.id}`}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 flex-wrap">
          <Badge className={`${actionColors[trade.action] || actionColors.CLOSE} border-0 text-[10px]`}>
            {getActionLabel(trade.action)}
          </Badge>
          <span className="font-medium text-sm">{trade.symbol}</span>
          {hasPnl && (
            <Badge className={`border-0 text-xs font-mono font-bold ${isProfit ? "bg-emerald-500/20 text-emerald-400" : "bg-red-500/20 text-red-400"}`}>
              {isProfit ? "+" : ""}${pnlValue.toFixed(2)}
            </Badge>
          )}
          {trade.source === "MANUAL" && (
            <Badge className="bg-yellow-500/10 text-yellow-500 border-0 text-[9px]">Manual</Badge>
          )}
        </div>
      </div>
      <div className="flex items-center justify-between text-xs">
        <div className="flex gap-3 flex-wrap">
          <span className="text-muted-foreground">Price: <span className="font-mono text-foreground">${trade.price.toFixed(4)}</span></span>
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

function SettingsDialog({ currentSettings, onSave }: { currentSettings?: PaperSettings; onSave: (settings: PaperSettings) => void }) {
  const [open, setOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const defaultExitPlan = {
    lookbackPeak: 96,
    peakZoneBuffer: 0.006,
    emaRetestBand: 0.003,
    tp1SellPct: 0.5,
    tp2SellPct: 0.3,
    stallBars: 4,
    stallExitPct: 0.5,
    runnerConfirmBars: 1,
    runnerConfirmBarsParabolic: 0,
    nextTouchWindowBars: 12,
    minQty: 0.0001,
  };

  const [settings, setSettings] = useState<PaperSettings>(currentSettings || {
    initialEquityUSDT: 10000,
    capitalPerTrade: 10000,
    riskPerTrade: 0.02,
    leverage: 3,
    feeRate: 0.0004,
    maxOpenPositions: 20,
    tradeOnSignal: "READY",
    minStopLossPct: 0.02,
    takeProfitRR: 2,
    exitPlan: defaultExitPlan,
  });

  const validateSettings = (): boolean => {
    const newErrors: Record<string, string> = {};
    const ep = settings.exitPlan || defaultExitPlan;

    if (ep.tp1SellPct < 0.1 || ep.tp1SellPct > 0.8) newErrors.tp1SellPct = "10% - 80%";
    if (ep.tp2SellPct < 0.1 || ep.tp2SellPct > 0.5) newErrors.tp2SellPct = "10% - 50%";
    if (ep.peakZoneBuffer < 0.001 || ep.peakZoneBuffer > 0.05) newErrors.peakZoneBuffer = "0.1% - 5%";
    if (ep.emaRetestBand < 0.0005 || ep.emaRetestBand > 0.02) newErrors.emaRetestBand = "0.05% - 2%";
    if (ep.stallBars < 2 || ep.stallBars > 10) newErrors.stallBars = "2 - 10 bars";
    if (ep.stallExitPct < 0.2 || ep.stallExitPct > 0.8) newErrors.stallExitPct = "20% - 80%";
    if (ep.lookbackPeak < 20 || ep.lookbackPeak > 200) newErrors.lookbackPeak = "20 - 200 bars";
    if (ep.runnerConfirmBars < 0 || ep.runnerConfirmBars > 5) newErrors.runnerConfirmBars = "0 - 5 bars";
    if (ep.nextTouchWindowBars < 1 || ep.nextTouchWindowBars > 48) newErrors.nextTouchWindowBars = "1 - 48 bars";
    if (ep.minQty <= 0 || ep.minQty > 1) newErrors.minQty = "> 0, max 1";
    const parabolic = ep.runnerConfirmBarsParabolic ?? 0;
    if (parabolic < 0 || parabolic > 5) newErrors.runnerConfirmBarsParabolic = "0 - 5 bars";

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSave = () => {
    if (!validateSettings()) return;
    onSave(settings);
    setOpen(false);
  };

  const ep = settings.exitPlan || defaultExitPlan;

  const inputClass = (field: string) => errors[field] ? "border-red-500" : "";

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" data-testid="button-settings">
          <Settings className="w-4 h-4 mr-2" />
          Settings
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>InTeL v2 Settings</DialogTitle>
          <DialogDescription>Configure your paper trading parameters</DialogDescription>
        </DialogHeader>
        
        <Tabs defaultValue="general" className="w-full">
          <TabsList className="w-full">
            <TabsTrigger value="general" className="flex-1">General</TabsTrigger>
            <TabsTrigger value="exitplan" className="flex-1">Exit Plan</TabsTrigger>
          </TabsList>
          
          <TabsContent value="general" className="space-y-4 mt-4">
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
                <Label>Capital Per Trade (USDT)</Label>
                <Input
                  type="number"
                  value={settings.capitalPerTrade}
                  onChange={(e) => setSettings({ ...settings, capitalPerTrade: parseFloat(e.target.value) || 10000 })}
                  data-testid="input-capital-per-trade"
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
                  onChange={(e) => setSettings({ ...settings, maxOpenPositions: parseInt(e.target.value) || 20 })}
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
          </TabsContent>
          
          <TabsContent value="exitplan" className="space-y-4 mt-4">
            <div className="p-3 bg-muted/30 rounded-md text-xs text-muted-foreground mb-4">
              <div className="flex items-center gap-2 mb-2">
                <Target className="w-4 h-4 text-primary" />
                <span className="font-medium text-foreground">Exit Plan Strategy</span>
              </div>
              <p>TP1 at peak zone, TP2 on EMA20 retest bounce, Runner trails EMA10. Stall exit triggers if price fails to hold above EMA20.</p>
            </div>
            
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>TP1 Sell %</Label>
                <Input
                  type="number"
                  step="5"
                  className={inputClass("tp1SellPct")}
                  value={ep.tp1SellPct * 100}
                  onChange={(e) => setSettings({ ...settings, exitPlan: { ...ep, tp1SellPct: (parseFloat(e.target.value) || 50) / 100 } })}
                  data-testid="input-tp1-sell-pct"
                />
                {errors.tp1SellPct && <p className="text-xs text-red-500">{errors.tp1SellPct}</p>}
              </div>
              <div className="space-y-2">
                <Label>TP2 Sell %</Label>
                <Input
                  type="number"
                  step="5"
                  className={inputClass("tp2SellPct")}
                  value={ep.tp2SellPct * 100}
                  onChange={(e) => setSettings({ ...settings, exitPlan: { ...ep, tp2SellPct: (parseFloat(e.target.value) || 30) / 100 } })}
                  data-testid="input-tp2-sell-pct"
                />
                {errors.tp2SellPct && <p className="text-xs text-red-500">{errors.tp2SellPct}</p>}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Peak Zone Buffer %</Label>
                <Input
                  type="number"
                  step="0.1"
                  className={inputClass("peakZoneBuffer")}
                  value={ep.peakZoneBuffer * 100}
                  onChange={(e) => setSettings({ ...settings, exitPlan: { ...ep, peakZoneBuffer: (parseFloat(e.target.value) || 0.6) / 100 } })}
                  data-testid="input-peak-zone-buffer"
                />
                {errors.peakZoneBuffer && <p className="text-xs text-red-500">{errors.peakZoneBuffer}</p>}
              </div>
              <div className="space-y-2">
                <Label>EMA Retest Band %</Label>
                <Input
                  type="number"
                  step="0.1"
                  className={inputClass("emaRetestBand")}
                  value={ep.emaRetestBand * 100}
                  onChange={(e) => setSettings({ ...settings, exitPlan: { ...ep, emaRetestBand: (parseFloat(e.target.value) || 0.3) / 100 } })}
                  data-testid="input-ema-retest-band"
                />
                {errors.emaRetestBand && <p className="text-xs text-red-500">{errors.emaRetestBand}</p>}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Stall Bars</Label>
                <Input
                  type="number"
                  className={inputClass("stallBars")}
                  value={ep.stallBars}
                  onChange={(e) => setSettings({ ...settings, exitPlan: { ...ep, stallBars: parseInt(e.target.value) || 4 } })}
                  data-testid="input-stall-bars"
                />
                {errors.stallBars && <p className="text-xs text-red-500">{errors.stallBars}</p>}
              </div>
              <div className="space-y-2">
                <Label>Stall Exit %</Label>
                <Input
                  type="number"
                  step="5"
                  className={inputClass("stallExitPct")}
                  value={ep.stallExitPct * 100}
                  onChange={(e) => setSettings({ ...settings, exitPlan: { ...ep, stallExitPct: (parseFloat(e.target.value) || 50) / 100 } })}
                  data-testid="input-stall-exit-pct"
                />
                {errors.stallExitPct && <p className="text-xs text-red-500">{errors.stallExitPct}</p>}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Peak Lookback (bars)</Label>
                <Input
                  type="number"
                  className={inputClass("lookbackPeak")}
                  value={ep.lookbackPeak}
                  onChange={(e) => setSettings({ ...settings, exitPlan: { ...ep, lookbackPeak: parseInt(e.target.value) || 96 } })}
                  data-testid="input-lookback-peak"
                />
                {errors.lookbackPeak && <p className="text-xs text-red-500">{errors.lookbackPeak}</p>}
              </div>
              <div className="space-y-2">
                <Label>Runner Confirm Bars</Label>
                <Input
                  type="number"
                  className={inputClass("runnerConfirmBars")}
                  value={ep.runnerConfirmBars}
                  onChange={(e) => setSettings({ ...settings, exitPlan: { ...ep, runnerConfirmBars: parseInt(e.target.value) || 1 } })}
                  data-testid="input-runner-confirm-bars"
                />
                {errors.runnerConfirmBars && <p className="text-xs text-red-500">{errors.runnerConfirmBars}</p>}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Next Touch Window (bars)</Label>
                <Input
                  type="number"
                  className={inputClass("nextTouchWindowBars")}
                  value={ep.nextTouchWindowBars}
                  onChange={(e) => setSettings({ ...settings, exitPlan: { ...ep, nextTouchWindowBars: parseInt(e.target.value) || 12 } })}
                  data-testid="input-next-touch-window"
                />
                {errors.nextTouchWindowBars && <p className="text-xs text-red-500">{errors.nextTouchWindowBars}</p>}
              </div>
              <div className="space-y-2">
                <Label>Min Qty</Label>
                <Input
                  type="number"
                  step="0.0001"
                  className={inputClass("minQty")}
                  value={ep.minQty}
                  onChange={(e) => setSettings({ ...settings, exitPlan: { ...ep, minQty: parseFloat(e.target.value) || 0.0001 } })}
                  data-testid="input-min-qty"
                />
                {errors.minQty && <p className="text-xs text-red-500">{errors.minQty}</p>}
              </div>
            </div>

            <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen} className="mt-4">
              <CollapsibleTrigger asChild>
                <Button variant="ghost" size="sm" className="w-full justify-between" data-testid="button-advanced-toggle">
                  <span className="text-sm text-muted-foreground">Advanced Settings</span>
                  <ChevronDown className={`w-4 h-4 transition-transform ${advancedOpen ? "rotate-180" : ""}`} />
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent className="pt-4 space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label>Runner Confirm Bars (Parabolic)</Label>
                    <Input
                      type="number"
                      className={inputClass("runnerConfirmBarsParabolic")}
                      value={ep.runnerConfirmBarsParabolic ?? 0}
                      onChange={(e) => setSettings({ ...settings, exitPlan: { ...ep, runnerConfirmBarsParabolic: parseInt(e.target.value) || 0 } })}
                      data-testid="input-runner-confirm-bars-parabolic"
                    />
                    {errors.runnerConfirmBarsParabolic && <p className="text-xs text-red-500">{errors.runnerConfirmBarsParabolic}</p>}
                    <p className="text-xs text-muted-foreground">Bars to confirm runner exit in parabolic regime (0 = immediate)</p>
                  </div>
                </div>
              </CollapsibleContent>
            </Collapsible>
          </TabsContent>
        </Tabs>
        
        <DialogFooter>
          <Button onClick={handleSave} data-testid="button-save-settings">Save Settings</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function PaperAccountV2() {
  const { toast } = useToast();

  const { data: state, isLoading } = useQuery<PaperAccountState>({
    queryKey: ["/api/paper-v2/state"],
    refetchInterval: 3000,
  });

  const { data: settings } = useQuery<PaperSettings>({
    queryKey: ["/api/paper-v2/settings"],
  });

  const resetMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/paper-v2/reset"),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/paper-v2/state"] });
      toast({ title: "Account reset", description: "Paper account has been reset to initial state" });
    },
  });

  const toggleMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/paper-v2/toggle"),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/paper-v2/state"] });
      toast({ title: state?.isPaused ? "Auto-trading resumed" : "Auto-trading paused" });
    },
  });

  const settingsMutation = useMutation({
    mutationFn: (newSettings: PaperSettings) => apiRequest("POST", "/api/paper-v2/settings", newSettings),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/paper-v2/state"] });
      queryClient.invalidateQueries({ queryKey: ["/api/paper-v2/settings"] });
      toast({ title: "Settings saved" });
    },
  });

  if (isLoading) {
    return (
      <PageContainer>
        <Skeleton className="h-8 w-64" />
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-24" />
          ))}
        </div>
        <Skeleton className="h-96" />
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <PageHeader
        icon={Wallet}
        title="InTeL v2"
        subtitle="InTeL v2 Paper Trading — 5× / $10K"
        badge={{
          text: state?.isPaused ? "Paused" : "Active",
          variant: state?.isPaused ? "warning" : "success"
        }}
      />

        <Card className="bg-muted/30 border-border">
          <CardContent className="p-3">
            <div className="flex items-center gap-2 text-xs">
              <AlertCircle className="w-4 h-4 text-primary flex-shrink-0" />
              <span className="text-muted-foreground">
                <strong className="text-foreground">Paper trading</strong> - All trades simulated. Each Ready signal auto-opens with $10k capital.
              </span>
            </div>
          </CardContent>
        </Card>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 sm:gap-4">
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
            isLive={(state?.unrealizedPnl ?? 0) !== 0}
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

        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 sm:gap-4">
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

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant={state?.isPaused ? "default" : "secondary"}
            size="sm"
            onClick={() => toggleMutation.mutate()}
            disabled={toggleMutation.isPending}
            data-testid="button-toggle-trading"
          >
            {state?.isPaused ? <Play className="w-4 h-4 mr-2" /> : <Pause className="w-4 h-4 mr-2" />}
            {state?.isPaused ? "Resume" : "Pause"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => resetMutation.mutate()}
            disabled={resetMutation.isPending}
            data-testid="button-reset-account"
          >
            <RotateCcw className="w-4 h-4 mr-2" />
            Reset
          </Button>
          <SettingsDialog currentSettings={settings} onSave={(s) => settingsMutation.mutate(s)} />
        </div>

        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center gap-2">
              <Zap className="w-5 h-5 text-primary" />
              <CardTitle className="text-lg">Open Positions</CardTitle>
              <Badge variant="outline">{state?.positions?.length || 0}</Badge>
            </div>
            <CardDescription>Positions with Exit Plan status (TP1/TP2/Runner/Stall)</CardDescription>
          </CardHeader>
          <CardContent>
            {state?.positions && state.positions.length > 0 ? (
              <ScrollArea className="h-[300px]">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pr-4">
                  {state.positions.map((position, index) => (
                    <PositionCard key={`pos-${position.id}-${index}`} position={position} />
                  ))}
                </div>
              </ScrollArea>
            ) : (
              <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
                <Activity className="w-8 h-8 mb-2" />
                <p>No open positions</p>
                <p className="text-xs">Positions open automatically on Ready/Confirm signals</p>
              </div>
            )}
          </CardContent>
        </Card>

        {state?.activeWatches && state.activeWatches.length > 0 && (
          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center gap-2">
                <Eye className="w-5 h-5 text-purple-400" />
                <CardTitle className="text-lg">Continuation Watches</CardTitle>
                <Badge className="bg-purple-500/20 text-purple-400 border-0">{state.activeWatches.length}</Badge>
              </div>
              <CardDescription>Symbols in CONTINUATION regime waiting for EMA20 retest entry</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {state.activeWatches.map((watch) => (
                  <Card key={watch.symbol} className="bg-purple-500/10 border-purple-500/30">
                    <CardContent className="p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <div className="font-medium text-sm">{watch.symbol}</div>
                        <div className="flex items-center gap-1">
                          {watch.retestSeen && (
                            <Badge className="bg-yellow-500/20 text-yellow-400 border-0 text-[10px]">RETEST</Badge>
                          )}
                          {watch.reclaimSeen && (
                            <Badge className="bg-emerald-500/20 text-emerald-400 border-0 text-[10px]">RECLAIM</Badge>
                          )}
                          {!watch.retestSeen && !watch.reclaimSeen && (
                            <Badge className="bg-blue-500/20 text-blue-400 border-0 text-[10px]">WATCHING</Badge>
                          )}
                        </div>
                      </div>
                      <div className="grid grid-cols-2 gap-2 text-xs">
                        <div>
                          <div className="text-muted-foreground">Peak High</div>
                          <div className="font-mono">${watch.peakHigh.toFixed(4)}</div>
                        </div>
                        <div>
                          <div className="text-muted-foreground">Status</div>
                          <div className="font-mono">{watch.retestSeen ? (watch.reclaimSeen ? "Ready" : "Waiting reclaim") : "Waiting retest"}</div>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-lg">Trade History</CardTitle>
            <CardDescription>All entries, partial exits, and full closes with reasons</CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            {state?.trades && state.trades.length > 0 ? (
              <ScrollArea className="h-[400px]">
                <div className="pr-4">
                  {state.trades.slice().reverse().map((trade, index) => (
                    <TradeRow key={`trade-${trade.id}-${index}`} trade={trade} />
                  ))}
                </div>
              </ScrollArea>
            ) : (
              <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
                <Clock className="w-8 h-8 mb-2" />
                <p>No trades yet</p>
                <p className="text-xs">Trade history appears after positions are opened</p>
              </div>
            )}
          </CardContent>
        </Card>
    </PageContainer>
  );
}
